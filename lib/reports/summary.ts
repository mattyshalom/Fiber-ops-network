import { localMonth } from "@/lib/billing/cycle";
import { stockLevels } from "@/lib/inventory-stock";
import { hasModule } from "@/lib/modules";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * The management summary (docs/p13-operations-platform-plan.md T11): one month on one page —
 * customers, money, network, incidents, field work, connection requests and inventory, each only
 * when the organization has that module. Figures are counted from the records, nothing estimated.
 */

export type Figure = { label: string; value: number | null; unit?: "naira" | "count" | "percent" | "hours"; note?: string };
export type Section = { key: string; title: string; figures: Figure[] };
export type Summary = { organization: string; month: string; from: Date; to: Date; generatedAt: Date; sections: Section[] };

const n = (v: bigint | number | null | undefined) => Number(v ?? 0);
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

/** "2026-11" → that month in the organization's time zone; default: this month. */
export function monthRange(label: string | null, now = new Date(), timeZone = rollupTimeZone()) {
  const m = label && /^\d{4}-(0[1-9]|1[0-2])$/.test(label) ? label : null;
  const [y, mo] = m ? m.split("-").map(Number) : [Number(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric" }).format(now)), Number(new Intl.DateTimeFormat("en-CA", { timeZone, month: "numeric" }).format(now))];
  const from = localMonth(y, mo, timeZone); const to = localMonth(y, mo + 1, timeZone);
  return { label: from.label, from: from.start, to: to.start };
}

export async function managementSummary(organizationId: string, monthLabel: string | null, now = new Date()): Promise<Summary> {
  const { label, from, to } = monthRange(monthLabel, now);
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } });
  const on = async (m: Parameters<typeof hasModule>[1]) => hasModule(organizationId, m);
  const inMonth = { gte: from, lt: to };
  const sections: Section[] = [];

  if (await on("subscribers")) {
    const [statuses, newCustomers, terminated, payments, charges, balances, requests] = await Promise.all([
      prisma.subscription.groupBy({ by: ["status"], where: { organizationId }, _count: { _all: true } }),
      prisma.customer.count({ where: { organizationId, createdAt: inMonth } }),
      prisma.subscriptionEvent.count({ where: { organizationId, kind: "STATUS", toStatus: "TERMINATED", at: inMonth } }),
      prisma.ledgerEntry.aggregate({ where: { organizationId, kind: "PAYMENT", createdAt: inMonth }, _sum: { amountKobo: true }, _count: { _all: true } }),
      prisma.ledgerEntry.aggregate({ where: { organizationId, kind: { in: ["RENEWAL", "FEE"] }, createdAt: inMonth }, _sum: { amountKobo: true } }),
      prisma.$queryRaw<Array<{ owing: bigint | null; debtors: bigint; credit: bigint | null }>>`
        SELECT sum(-b) FILTER (WHERE b < 0) AS owing, count(*) FILTER (WHERE b < 0) AS debtors, sum(b) FILTER (WHERE b > 0) AS credit
        FROM (SELECT sum("amountKobo") AS b FROM "LedgerEntry" WHERE "organizationId" = ${organizationId}::uuid AND "createdAt" < ${to} GROUP BY "customerId") w`,
      prisma.serviceRequest.groupBy({ by: ["stage"], where: { organizationId, createdAt: inMonth }, _count: { _all: true } }),
    ]);
    const st = (s: string) => statuses.find((x) => x.status === s)?._count._all ?? 0;
    const live = st("ACTIVE") + st("GRACE");
    sections.push({ key: "customers", title: "Customers", figures: [
      { label: "Services live (active + grace)", value: live, unit: "count" }, { label: "In grace (unpaid)", value: st("GRACE"), unit: "count" },
      { label: "Suspended", value: st("SUSPENDED"), unit: "count" }, { label: "New customers this month", value: newCustomers, unit: "count" },
      { label: "Services terminated this month", value: terminated, unit: "count" },
    ] });
    sections.push({ key: "money", title: "Money", figures: [
      { label: "Collected (payments)", value: n(payments._sum.amountKobo) / 100, unit: "naira", note: `${payments._count._all} payment${payments._count._all === 1 ? "" : "s"}` },
      { label: "Billed (renewals and charges)", value: (-n(charges._sum.amountKobo) / 100) || 0, unit: "naira" },
      { label: "Owed by customers at month end", value: n(balances[0]?.owing) / 100, unit: "naira", note: `${n(balances[0]?.debtors)} customer${n(balances[0]?.debtors) === 1 ? "" : "s"}` },
      { label: "Prepaid credit held at month end", value: n(balances[0]?.credit) / 100, unit: "naira" },
    ] });
    const req = (s: string) => requests.find((x) => x.stage === s)?._count._all ?? 0;
    const installed = await prisma.serviceRequest.count({ where: { organizationId, installedAt: inMonth } });
    sections.push({ key: "requests", title: "Connection requests", figures: [
      { label: "New requests", value: requests.reduce((s, r) => s + r._count._all, 0), unit: "count" }, { label: "Installed this month", value: installed, unit: "count" },
      { label: "Still open from this month", value: req("NEW") + req("SURVEY") + req("INSTALL"), unit: "count" }, { label: "Lost", value: req("LOST"), unit: "count" },
    ] });
  }

  if (await on("monitoring")) {
    const [devices, onts, alarms] = await Promise.all([
      prisma.nmsDevice.groupBy({ by: ["state"], where: { organizationId, enabled: true }, _count: { _all: true } }),
      prisma.nmsOnt.groupBy({ by: ["status"], where: { organizationId, status: { not: "REMOVED" } }, _count: { _all: true } }),
      prisma.nmsAlarm.groupBy({ by: ["severity"], where: { organizationId, openedAt: inMonth }, _count: { _all: true } }),
    ]);
    const dTotal = devices.reduce((s, d) => s + d._count._all, 0); const dUp = devices.find((d) => d.state === "UP")?._count._all ?? 0;
    const oTotal = onts.reduce((s, d) => s + d._count._all, 0); const oOn = onts.find((d) => d.status === "ONLINE")?._count._all ?? 0;
    const al = (s: string) => alarms.find((a) => a.severity === s)?._count._all ?? 0;
    sections.push({ key: "network", title: "Network (now, and alarms this month)", figures: [
      { label: "Devices up", value: dUp, unit: "count", note: `of ${dTotal}` }, { label: "ONUs online", value: pct(oOn, oTotal), unit: "percent", note: `${oOn} of ${oTotal}` },
      { label: "Critical alarms", value: al("CRITICAL"), unit: "count" }, { label: "Major alarms", value: al("MAJOR"), unit: "count" },
      { label: "Minor and warning alarms", value: al("MINOR") + al("WARNING"), unit: "count" },
    ] });
  }

  if (await on("incidents")) {
    const [opened, closed, openNow] = await Promise.all([
      prisma.incident.count({ where: { organizationId, createdAt: inMonth } }),
      prisma.incident.findMany({ where: { organizationId, closedAt: inMonth }, select: { createdAt: true, closedAt: true } }),
      prisma.incident.count({ where: { organizationId, status: { notIn: ["RESOLVED", "CLOSED"] } } }),
    ]);
    const hours = closed.map((c) => (c.closedAt!.getTime() - c.createdAt.getTime()) / 3_600_000).sort((a, b) => a - b);
    const median = hours.length ? Math.round(hours[Math.floor(hours.length / 2)] * 10) / 10 : null;
    sections.push({ key: "incidents", title: "Incidents", figures: [
      { label: "Opened", value: opened, unit: "count" }, { label: "Closed", value: closed.length, unit: "count" },
      { label: "Median time to close", value: median, unit: "hours" }, { label: "Open now", value: openNow, unit: "count" },
    ] });
  }

  const [jobsDone, jobsOpen, jobKinds] = await Promise.all([
    prisma.fieldJob.count({ where: { organizationId, status: "DONE", doneAt: inMonth } }),
    prisma.fieldJob.count({ where: { organizationId, status: { in: ["OPEN", "ASSIGNED", "EN_ROUTE", "ON_SITE"] } } }),
    prisma.fieldJob.groupBy({ by: ["kind"], where: { organizationId, status: "DONE", doneAt: inMonth }, _count: { _all: true } }),
  ]);
  if (jobsDone || jobsOpen) {
    const k = (s: string) => jobKinds.find((j) => j.kind === s)?._count._all ?? 0;
    sections.push({ key: "field", title: "Field work", figures: [
      { label: "Jobs done", value: jobsDone, unit: "count" }, { label: "Faults fixed", value: k("INCIDENT"), unit: "count" }, { label: "Installations", value: k("INSTALL"), unit: "count" },
      { label: "ONU replacements", value: k("ONU_REPLACEMENT"), unit: "count" }, { label: "Jobs open now", value: jobsOpen, unit: "count" },
    ] });
  }

  if (await on("inventory")) {
    const lines = await stockLevels(organizationId);
    const issued = await prisma.inventoryMovement.count({ where: { organizationId, type: "ISSUE", createdAt: inMonth } });
    sections.push({ key: "inventory", title: "Inventory (now)", figures: [
      { label: "Stock value (at last cost)", value: lines.reduce((s, l) => s + l.valueKobo, 0) / 100, unit: "naira", note: lines.some((l) => l.onHand && !l.unitCostKobo) ? "some items have no cost" : undefined },
      { label: "Items low on stock", value: lines.filter((l) => l.low).length, unit: "count" }, { label: "Issues this month", value: issued, unit: "count" },
    ] });
  }

  return { organization: org.name, month: label, from, to, generatedAt: now, sections };
}

export const formatFigure = (f: Figure) => (f.value === null ? "—" : f.unit === "naira" ? `NGN ${f.value.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  : f.unit === "percent" ? `${f.value} %` : f.unit === "hours" ? `${f.value} h` : f.value.toLocaleString("en-NG"));
