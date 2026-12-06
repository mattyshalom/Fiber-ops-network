import { localDay } from "@/lib/billing/cycle";
import { departmentOf, type DepartmentKey } from "@/lib/departments";
import { stockLevels } from "@/lib/inventory-stock";
import { timesheet } from "@/lib/jobs/timesheets";
import { hasModule } from "@/lib/modules";
import { pollerIsolatedSince } from "@/lib/nms/isolation";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * Department dashboards (2026-12-03): the home screen of each department (lib/departments.ts),
 * counted live from the records. One shape for all, so one screen draws them: sections of figures
 * (each can open the screen where the work is) and short lists of what to do next. Only what the
 * organization's modules cover is shown.
 */

export type Tone = "ok" | "warn" | "bad";
export type Figure = { label: string; value: number | string; note?: string; tone?: Tone; open?: string };
export type ListRow = { text: string; sub?: string; tone?: Tone };
export type Section = { title: string; figures: Figure[]; list?: { title: string; rows: ListRow[]; empty: string; open?: string } };
export type DepartmentHome = { department: DepartmentKey; name: string; notice?: string; sections: Section[] };

type Who = { id: string; role: string; organizationId: string };
const OPEN_INCIDENT = { notIn: ["RESOLVED", "CLOSED"] } as { notIn: Array<"RESOLVED" | "CLOSED"> };
const OPEN_JOB = { in: ["OPEN", "ASSIGNED", "EN_ROUTE", "ON_SITE"] } as { in: Array<"OPEN" | "ASSIGNED" | "EN_ROUTE" | "ON_SITE"> };
const OPEN_TICKET = { notIn: ["RESOLVED", "CLOSED"] };
const JOB_STATUS: Record<string, string> = { OPEN: "Not assigned", ASSIGNED: "Assigned", EN_ROUTE: "On the way", ON_SITE: "On site" };
const SEVERITY_TONE: Record<string, Tone> = { CRITICAL: "bad", MAJOR: "bad", MINOR: "warn", WARNING: "warn" };
const when = (d: Date | null | undefined, tz: string) => (d ? d.toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "no time set");
const hours = (minutes: number) => `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, "0")}`;
const warnIf = (n: number, tone: Tone = "warn"): Tone | undefined => (n > 0 ? tone : undefined);

/** Monday of this week (local) to today, as YYYY-MM-DD, and the instant the week started. */
function thisWeek(now: Date, tz: string) {
  const today = localDay(now, tz);
  const dow = (new Date(`${today.date}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const monday = localDay(now, tz, -dow);
  return { from: monday.date, to: today.date, start: monday.start, todayStart: today.start, tomorrowStart: localDay(now, tz, 1).start };
}

export async function departmentHome(who: Who, now = new Date()): Promise<DepartmentHome | null> {
  const dept = departmentOf(who.role);
  if (!dept || dept.key === "accounts") return null; // Accounts' dashboard is the financial overview.
  const tz = rollupTimeZone();
  const org = who.organizationId;
  const on = async (m: Parameters<typeof hasModule>[1]) => hasModule(org, m);
  const sections: Section[] = [];
  let notice: string | undefined;
  const week = thisWeek(now, tz);

  // ---------- pieces used by several departments ----------
  const network = async () => {
    const [devices, onts, alarms, list] = await Promise.all([
      prisma.nmsDevice.groupBy({ by: ["state"], where: { organizationId: org, enabled: true }, _count: true }),
      prisma.nmsOnt.groupBy({ by: ["status"], where: { organizationId: org, status: { not: "REMOVED" } }, _count: true }),
      prisma.nmsAlarm.groupBy({ by: ["severity"], where: { organizationId: org, state: { not: "CLEARED" } }, _count: true }),
      prisma.nmsAlarm.findMany({ where: { organizationId: org, state: { not: "CLEARED" } }, orderBy: { openedAt: "desc" }, take: 8,
        select: { title: true, severity: true, openedAt: true, device: { select: { name: true } } } }),
    ]);
    const total = devices.reduce((s, d) => s + d._count, 0);
    const down = devices.find((d) => d.state === "DOWN")?._count ?? 0;
    const degraded = devices.find((d) => d.state === "DEGRADED")?._count ?? 0;
    const ontTotal = onts.reduce((s, o) => s + o._count, 0);
    const ontOff = onts.filter((o) => o.status !== "ONLINE").reduce((s, o) => s + o._count, 0);
    const sev = (s: string) => alarms.find((a) => a.severity === s)?._count ?? 0;
    const serious = sev("CRITICAL") + sev("MAJOR");
    return {
      figures: [
        { label: "Devices down", value: down, note: `of ${total} monitored${degraded ? ` · ${degraded} degraded` : ""}`, tone: warnIf(down, "bad"), open: "nms" },
        { label: "Customer ONUs offline", value: ontOff, note: `of ${ontTotal}`, tone: warnIf(ontOff), open: "nms" },
        { label: "Critical and major alarms", value: serious, note: `${sev("MINOR") + sev("WARNING")} minor or warning`, tone: warnIf(serious, "bad"), open: "nms" },
      ] as Figure[],
      alarms: list.map((a) => ({ text: `${a.device.name}: ${a.title}`, sub: `${a.severity.toLowerCase()} · since ${when(a.openedAt, tz)}`, tone: SEVERITY_TONE[a.severity] })),
    };
  };
  const lowStock = async (): Promise<Figure[]> => {
    if (!(await on("inventory"))) return [];
    const lines = await stockLevels(org);
    const low = lines.filter((l) => l.low).length;
    return [{ label: "Stock items low", value: low, note: low ? "below their reorder level" : "all above reorder level", tone: warnIf(low), open: "inventory" }];
  };

  // ---------- NOC ----------
  if (dept.key === "noc") {
    if (await on("monitoring")) {
      const [n, paused] = await Promise.all([network(), pollerIsolatedSince(now)]);
      if (paused) notice = `Monitoring readings are paused since ${when(paused, tz)}: the monitoring server cannot reach any device.`;
      sections.push({ title: "Network now", figures: n.figures, list: { title: "Open alarms", rows: n.alarms, empty: "No open alarms.", open: "nms" } });
    }
    if (await on("incidents")) {
      const [nocOpen, allOpen, unacked, list] = await Promise.all([
        prisma.incident.count({ where: { organizationId: org, status: OPEN_INCIDENT, currentTeam: "NOC" } }),
        prisma.incident.count({ where: { organizationId: org, status: OPEN_INCIDENT } }),
        prisma.incident.count({ where: { organizationId: org, status: "OPEN", currentTeam: "NOC" } }),
        prisma.incident.findMany({ where: { organizationId: org, status: OPEN_INCIDENT, currentTeam: "NOC" }, orderBy: { createdAt: "desc" }, take: 6, select: { title: true, severity: true, status: true, createdAt: true } }),
      ]);
      sections.push({ title: "Incidents", figures: [
        { label: "With the NOC", value: nocOpen, note: `${allOpen} open in all`, tone: warnIf(nocOpen), open: "portal" },
        { label: "Not yet acknowledged", value: unacked, tone: warnIf(unacked, "bad"), open: "portal" },
      ], list: { title: "Incidents with the NOC", rows: list.map((i) => ({ text: i.title, sub: `${i.severity.toLowerCase()} · ${i.status.replaceAll("_", " ").toLowerCase()} · ${when(i.createdAt, tz)}`, tone: i.severity === "CRITICAL" || i.severity === "HIGH" ? "bad" : undefined })), empty: "Nothing with the NOC.", open: "portal" } });
    }
    const jobs = await prisma.fieldJob.groupBy({ by: ["status"], where: { organizationId: org, status: OPEN_JOB }, _count: true });
    const unassigned = jobs.find((j) => j.status === "OPEN")?._count ?? 0;
    sections.push({ title: "Field work", figures: [
      { label: "Field jobs open", value: jobs.reduce((s, j) => s + j._count, 0), note: `${unassigned} not assigned`, tone: warnIf(unassigned), open: "jobs" },
      ...(await lowStock()),
    ] });
  }

  // ---------- Engineering ----------
  if (dept.key === "engineering") {
    const [mine, today, doneWeek, sheet] = await Promise.all([
      prisma.fieldJob.findMany({ where: { organizationId: org, assignedToId: who.id, status: OPEN_JOB }, orderBy: [{ scheduledAt: "asc" }, { id: "asc" }], take: 10,
        select: { title: true, status: true, scheduledAt: true, address: true } }),
      prisma.fieldJob.count({ where: { organizationId: org, assignedToId: who.id, status: OPEN_JOB, scheduledAt: { gte: week.todayStart, lt: week.tomorrowStart } } }),
      prisma.fieldJob.count({ where: { organizationId: org, assignedToId: who.id, status: "DONE", doneAt: { gte: week.start } } }),
      timesheet(org, week.from, week.to, who.id, tz),
    ]);
    const myMinutes = sheet.people[0]?.totals.total ?? 0;
    const overdue = mine.filter((j) => j.scheduledAt && j.scheduledAt < now).length;
    sections.push({ title: "My jobs", figures: [
      { label: "Open", value: mine.length, note: `${today} for today`, open: "jobs" },
      { label: "Overdue", value: overdue, note: "past their time", tone: warnIf(overdue, "bad"), open: "jobs" },
      { label: "Done this week", value: doneWeek, note: `${hours(myMinutes)} hours worked`, tone: "ok", open: "jobs" },
    ], list: { title: "Next up", rows: mine.map((j) => ({ text: j.title, sub: `${JOB_STATUS[j.status] ?? j.status} · ${when(j.scheduledAt, tz)}${j.address ? ` · ${j.address}` : ""}`, tone: j.scheduledAt && j.scheduledAt < now ? "bad" : undefined })), empty: "No open jobs. Nice.", open: "jobs" } });
    if (await on("incidents")) {
      const [team, mineInc] = await Promise.all([
        prisma.incident.count({ where: { organizationId: org, status: OPEN_INCIDENT, currentTeam: "ENGINEERING" } }),
        prisma.incident.count({ where: { organizationId: org, status: OPEN_INCIDENT, assignedToId: who.id } }),
      ]);
      sections.push({ title: "Incidents", figures: [
        { label: "With engineering", value: team, tone: warnIf(team), open: "portal" },
        { label: "Assigned to me", value: mineInc, tone: warnIf(mineInc), open: "portal" },
      ] });
    }
    const stock = await lowStock();
    if (stock.length) sections.push({ title: "Stock", figures: stock });
  }

  // ---------- Customer support ----------
  if (dept.key === "support") {
    if (await on("subscribers")) {
      const [tickets, unassigned, newest, requests, newReq, subs] = await Promise.all([
        prisma.supportTicket.groupBy({ by: ["status"], where: { organizationId: org, status: OPEN_TICKET }, _count: true }),
        prisma.supportTicket.count({ where: { organizationId: org, status: OPEN_TICKET, assignedToId: null } }),
        prisma.supportTicket.findMany({ where: { organizationId: org, status: OPEN_TICKET }, orderBy: { createdAt: "desc" }, take: 6, select: { subject: true, category: true, status: true, createdAt: true, customer: { select: { accountRef: true, name: true } } } }),
        prisma.serviceRequest.groupBy({ by: ["stage"], where: { organizationId: org }, _count: true }),
        prisma.serviceRequest.findMany({ where: { organizationId: org, stage: "NEW" }, orderBy: { createdAt: "desc" }, take: 5, select: { name: true, address: true, createdAt: true } }),
        prisma.subscription.groupBy({ by: ["status"], where: { organizationId: org }, _count: true }),
      ]);
      const open = tickets.reduce((s, t) => s + t._count, 0);
      const waitingUs = tickets.find((t) => t.status === "OPEN")?._count ?? 0;
      const stage = (s: string) => requests.find((r) => r.stage === s)?._count ?? 0;
      const st = (s: string) => subs.find((x) => x.status === s)?._count ?? 0;
      sections.push({ title: "Customer questions", figures: [
        { label: "Open tickets", value: open, note: `${waitingUs} waiting for us · ${unassigned} not assigned`, tone: warnIf(waitingUs), open: "desk" },
      ], list: { title: "Latest open tickets", rows: newest.map((t) => ({ text: `${t.customer.accountRef} · ${t.customer.name}: ${t.subject}`, sub: `${t.category.toLowerCase()} · ${t.status.replaceAll("_", " ").toLowerCase()} · ${when(t.createdAt, tz)}` })), empty: "No open tickets.", open: "desk" } });
      sections.push({ title: "Sign-ups and accounts", figures: [
        { label: "New connection requests", value: stage("NEW"), note: `${stage("SURVEY")} at survey · ${stage("INSTALL")} at installation`, tone: warnIf(stage("NEW")), open: "requests" },
        { label: "Customers in grace", value: st("GRACE"), note: "unpaid, still connected: remind them", tone: warnIf(st("GRACE")), open: "billing" },
        { label: "Suspended", value: st("SUSPENDED"), note: `${st("ACTIVE")} active`, tone: warnIf(st("SUSPENDED")), open: "billing" },
      ], list: { title: "New requests", rows: newReq.map((r) => ({ text: r.name, sub: `${r.address} · ${when(r.createdAt, tz)}` })), empty: "No new requests.", open: "requests" } });
    }
    if (await on("incidents")) {
      const [allOpen, withSupport, affected] = await Promise.all([
        prisma.incident.count({ where: { organizationId: org, status: OPEN_INCIDENT } }),
        prisma.incident.count({ where: { organizationId: org, status: OPEN_INCIDENT, currentTeam: "CUSTOMER_SUPPORT" } }),
        prisma.incidentCustomer.findMany({ where: { organizationId: org, incident: { status: OPEN_INCIDENT } }, distinct: ["customerId"], select: { customerId: true } }),
      ]);
      sections.push({ title: "Service problems", figures: [
        { label: "Open incidents", value: allOpen, note: `${affected.length} customer${affected.length === 1 ? "" : "s"} affected`, tone: warnIf(allOpen), open: "incidents" },
        { label: "Back with support", value: withSupport, note: "to confirm with customers", tone: warnIf(withSupport), open: "incidents" },
      ] });
    }
  }

  // ---------- Network planning ----------
  if (dept.key === "planning" && (await on("network"))) {
    const [projects, review, attention, assets, ports, usedPorts, waiting] = await Promise.all([
      prisma.project.groupBy({ by: ["status"], where: { organizationId: org }, _count: true }),
      prisma.assetSurvey.count({ where: { organizationId: org, status: "SUBMITTED" } }),
      prisma.assetSurvey.count({ where: { organizationId: org, status: "NEEDS_ATTENTION" } }),
      prisma.asset.groupBy({ by: ["type"], where: { organizationId: org }, _count: true }),
      prisma.fatPort.count({ where: { organizationId: org } }),
      prisma.fatPort.count({ where: { organizationId: org, customerId: { not: null } } }),
      prisma.assetSurvey.findMany({ where: { organizationId: org, status: "SUBMITTED" }, orderBy: { submittedAt: "asc" }, take: 6, select: { submittedAt: true, asset: { select: { name: true, type: true } } } }),
    ]);
    const a = (t: string) => assets.find((x) => x.type === t)?._count ?? 0;
    const active = projects.filter((p) => !["CLOSED", "ARCHIVED", "CANCELLED", "DONE"].includes(p.status)).reduce((s, p) => s + p._count, 0);
    sections.push({ title: "Plans and surveys", figures: [
      { label: "Active projects", value: active, note: `${projects.reduce((s, p) => s + p._count, 0)} in all`, open: "projects" },
      { label: "Surveys to review", value: review, note: `${attention} sent back for attention`, tone: warnIf(review), open: "surveys" },
    ], list: { title: "Waiting for your review", rows: waiting.map((s) => ({ text: `${s.asset.name}`, sub: `${s.asset.type.toLowerCase()} · submitted ${when(s.submittedAt, tz)}` })), empty: "No surveys waiting.", open: "surveys" } });
    const portUse = ports ? Math.round((usedPorts / ports) * 100) : 0;
    sections.push({ title: "Network records", figures: [
      { label: "PoPs", value: a("POP"), open: "pop" },
      { label: "FDTs and FATs", value: a("FDT") + a("FAT"), note: `${a("CLOSURE")} closures`, open: "map" },
      { label: "Cables", value: a("CABLE"), open: "map" },
      { label: "Customer ports in use", value: `${portUse} %`, note: `${usedPorts} of ${ports} FAT ports`, tone: portUse >= 85 ? "warn" : undefined, open: "connections" },
    ] });
    if (await on("subscribers")) {
      const atSurvey = await prisma.serviceRequest.count({ where: { organizationId: org, stage: "SURVEY" } });
      sections.push({ title: "Demand", figures: [{ label: "Connection requests at survey", value: atSurvey, note: "need a port and a route", tone: warnIf(atSurvey) }] });
    }
    const stock = await lowStock();
    if (stock.length) sections.push({ title: "Stock", figures: stock });
  }

  // ---------- Field operations (supervisor) ----------
  if (dept.key === "field") {
    const [jobs, overdue, doneWeek, unassigned, sheet] = await Promise.all([
      prisma.fieldJob.groupBy({ by: ["status"], where: { organizationId: org, status: OPEN_JOB }, _count: true }),
      prisma.fieldJob.findMany({ where: { organizationId: org, status: OPEN_JOB, scheduledAt: { lt: now } }, orderBy: { scheduledAt: "asc" }, take: 6, select: { title: true, scheduledAt: true, assignedTo: { select: { displayName: true } } } }),
      prisma.fieldJob.count({ where: { organizationId: org, status: "DONE", doneAt: { gte: week.start } } }),
      prisma.fieldJob.findMany({ where: { organizationId: org, status: "OPEN" }, orderBy: [{ scheduledAt: "asc" }, { id: "asc" }], take: 6, select: { title: true, scheduledAt: true, address: true } }),
      timesheet(org, week.from, week.to, null, tz),
    ]);
    const s = (k: string) => jobs.find((j) => j.status === k)?._count ?? 0;
    const teamMinutes = sheet.people.reduce((t, p) => t + p.totals.total, 0);
    const toCheck = sheet.people.reduce((t, p) => t + p.totals.flagged, 0);
    sections.push({ title: "Jobs", figures: [
      { label: "Not assigned", value: s("OPEN"), tone: warnIf(s("OPEN")), open: "jobs" },
      { label: "With technicians", value: s("ASSIGNED") + s("EN_ROUTE") + s("ON_SITE"), note: `${s("EN_ROUTE")} on the way · ${s("ON_SITE")} on site`, open: "jobs" },
      { label: "Overdue", value: overdue.length, tone: warnIf(overdue.length, "bad"), open: "jobs" },
      { label: "Done this week", value: doneWeek, note: `${hours(teamMinutes)} team hours${toCheck ? ` · ${toCheck} to check` : ""}`, tone: "ok", open: "jobs" },
    ], list: { title: "Waiting for a technician", rows: unassigned.map((j) => ({ text: j.title, sub: `${when(j.scheduledAt, tz)}${j.address ? ` · ${j.address}` : ""}` })), empty: "Every job has a technician.", open: "jobs" } });
    if (overdue.length) sections.push({ title: "Overdue", figures: [], list: { title: "Past their time", rows: overdue.map((j) => ({ text: j.title, sub: `${j.assignedTo?.displayName ?? "not assigned"} · was due ${when(j.scheduledAt, tz)}`, tone: "bad" })), empty: "", open: "jobs" } });
    if (await on("network")) {
      const surveys = await prisma.assetSurvey.groupBy({ by: ["status"], where: { organizationId: org, status: { in: ["ASSIGNED", "IN_PROGRESS", "NEEDS_ATTENTION"] } }, _count: true });
      const sv = (k: string) => surveys.find((x) => x.status === k)?._count ?? 0;
      sections.push({ title: "Surveys", figures: [
        { label: "Surveys in the field", value: sv("ASSIGNED") + sv("IN_PROGRESS"), note: `${sv("IN_PROGRESS")} started`, open: "surveys" },
        { label: "Sent back for attention", value: sv("NEEDS_ATTENTION"), tone: warnIf(sv("NEEDS_ATTENTION")), open: "surveys" },
      ] });
    }
    const stock = await lowStock();
    if (stock.length) sections.push({ title: "Stock", figures: stock });
  }

  return { department: dept.key, name: dept.name, notice, sections: sections.filter((s) => s.figures.length || s.list) };
}

