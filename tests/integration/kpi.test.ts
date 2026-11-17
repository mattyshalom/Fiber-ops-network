import { beforeAll, describe, expect, it } from "vitest";
import { POST as addExclusion } from "@/app/api/kpi/exclusions/route";
import { DELETE as removeExclusion } from "@/app/api/kpi/exclusions/[id]/route";
import { GET as pending } from "@/app/api/kpi/me/pending/route";
import { POST as acknowledge } from "@/app/api/kpi/people/[userId]/acknowledge/route";
import { PUT as appraise } from "@/app/api/kpi/people/[userId]/appraisal/route";
import { GET as scorecard } from "@/app/api/kpi/people/[userId]/route";
import { GET as getTargets, PUT as putTargets } from "@/app/api/kpi/targets/route";
import { GET as team } from "@/app/api/kpi/team/route";
import { GET as exportCsv } from "@/app/api/kpi/export/route";
import { GET as history } from "@/app/api/kpi/people/[userId]/history/route";
import { PUT as setSupervisor } from "@/app/api/kpi/people/[userId]/supervisor/route";
import { currentPeriod, periodRange, shiftPeriod } from "@/lib/kpi/periods";
import { prisma } from "@/lib/prisma";
import { createClosure, createOrg, params, readJson, request, signInAs, type TestUser } from "./helpers";

/**
 * Staff KPIs: attribution from real records, who sees and appraises whom,
 * exclusions, the appraisal lifecycle (draft, sign, freeze, acknowledge,
 * reopen), targets, and organization isolation.
 */
type Metric = { key: string; value: number | null; count: number; excludedCount: number; enough: boolean; score: number | null; target: number; roleAverage: number | null; samples: Array<{ entityId: string; excluded: boolean; exclusionId: string | null }> };
type Card = { user: { id: string }; period: string; live: boolean; frozen: boolean; metrics: Metric[]; overall: { score: number | null }; appraisal: { status: string; rating: number | null; staffAcknowledgedAt: string | null } | null; canAppraise: boolean; canAcknowledge: boolean; notes: string[] };

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const TZ = "Africa/Lagos";
const now = currentPeriod(TZ);
const last = shiftPeriod(now, -1);
const lastStart = periodRange(last, TZ).start;
const at = (day: number, minutes = 0) => new Date(lastStart.getTime() + (day - 1) * 86_400_000 + 9 * 3_600_000 + minutes * 60_000);
const extra: TestUser[] = [];
const ids = {} as Record<string, string>;

async function card(viewer: TestUser, userId: string, period = last) {
  await signInAs(viewer);
  return readJson<Card & { error?: string }>(await scorecard(request(`/api/kpi/people/${userId}?period=${period}`), params({ userId })));
}
const metric = (c: Card, key: string) => c.metrics.find((m) => m.key === key)!;
async function audit(entityType: string, entityId: string, action: string, actorId: string, when: Date) {
  await prisma.auditEvent.create({ data: { organizationId: a.id, actorId, action, entityType, entityId, createdAt: when, details: {} } });
}
/** An incident handled end to end: support → NOC → engineer, optionally reopened. */
async function incident(engineer: TestUser, day: number, opts: { reopen?: boolean; ackMinutes?: number } = {}) {
  const row = await prisma.incident.create({ data: { organizationId: a.id, assetId: ids.asset, title: `Outage ${day}`, description: "No service", severity: "HIGH", createdAt: at(day) } });
  await audit("Incident", row.id, "INCIDENT_SENT_TO_NOC", a.users.CUSTOMER_SUPPORT.id, at(day, 10));
  await audit("Incident", row.id, "INCIDENT_SENT_TO_ENGINEERING", a.users.NOC_ENGINEER.id, at(day, 40));
  await audit("Incident", row.id, "INCIDENT_ACKNOWLEDGED", engineer.id, at(day, 40 + (opts.ackMinutes ?? 15)));
  await audit("Incident", row.id, "INCIDENT_ENGINEER_RESOLVED", engineer.id, at(day, 200));
  await audit("Incident", row.id, "INCIDENT_CUSTOMER_CONTACT_LOGGED", a.users.CUSTOMER_SUPPORT.id, at(day, 230));
  if (opts.reopen) await audit("Incident", row.id, "INCIDENT_REOPENED", a.users.CUSTOMER_SUPPORT.id, at(day + 1));
  return row.id;
}

beforeAll(async () => {
  a = await createOrg("KPI A");
  b = await createOrg("KPI B");
  ids.asset = (await createClosure(a.id, `KPI-CL-${a.tag}`)).id;
  // Installed before last month, so it counts toward "inspections up to date" for that month.
  await prisma.asset.update({ where: { id: ids.asset }, data: { createdAt: at(1) } });
  for (const n of [1, 2]) {
    const u = await prisma.user.create({ data: { organizationId: a.id, email: `eng${n}-${a.tag}@it.invalid`, displayName: `Engineer ${n} ${a.tag}`, role: "ENGINEER", passwordHash: "x" } });
    extra.push({ id: u.id, email: u.email, name: u.displayName, organizationId: a.id, role: "ENGINEER" });
  }
  const eng = a.users.ENGINEER;
  ids.reopened = await incident(eng, 3, { reopen: true });
  await incident(eng, 5);
  await incident(eng, 7, { ackMinutes: 45 });
  await incident(eng, 9);
  for (const other of extra) for (const day of [4, 6, 8]) await incident(other, day);

  // Surveys: one sent back, then verified.
  const survey = await prisma.assetSurvey.create({ data: { organizationId: a.id, assetId: ids.asset, title: "Closure check", assignedToId: eng.id } });
  await audit("AssetSurvey", survey.id, "SURVEY_SUBMITTED", eng.id, at(10));
  await audit("AssetSurvey", survey.id, "SURVEY_NEEDS_ATTENTION", a.users.NETWORK_PLANNER.id, at(10, 120));
  await audit("AssetSurvey", survey.id, "SURVEY_SUBMITTED", eng.id, at(11));
  await audit("AssetSurvey", survey.id, "SURVEY_VERIFIED", a.users.NETWORK_PLANNER.id, at(11, 60));

  // Alarms acknowledged by the NOC (one held back by maintenance: not counted for speed).
  const device = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "kpi-core", kind: "ROUTER", managementIp: "10.88.0.1" } });
  for (const [i, minutes, suppressed] of [[1, 4, null], [2, 8, null], [3, 30, "MAINTENANCE"]] as const) {
    await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: device.id, type: `TEST_${i}`, severity: "CRITICAL", state: "CLEARED", title: `alarm ${i}`, openedAt: at(12 + i), acknowledgedAt: at(12 + i, minutes), acknowledgedById: a.users.NOC_ENGINEER.id, suppressedReason: suppressed, clearedAt: at(13 + i) } });
  }

  // Punch items for the planner: two on time, one late.
  const project = await prisma.project.create({ data: { organizationId: a.id, name: "Akute", code: `AK-${a.tag}` } });
  const [year, month] = last.split("-").map(Number);
  const due = (day: number) => new Date(Date.UTC(year, month - 1, day));
  for (const [day, closedDay] of [[10, 9], [12, 12], [14, 16]] as const) {
    await prisma.projectPunchItem.create({ data: { organizationId: a.id, projectId: project.id, description: `Item ${day}`, assignedTo: a.users.NETWORK_PLANNER.id, dueDate: due(day), status: "CLOSED", closedAt: new Date(due(closedDay).getTime() + 12 * 3_600_000) } });
  }
});

describe("figures from records", () => {
  it("credits each role for its own step", async () => {
    const eng = (await card(a.users.ENGINEER, "me")).body;
    expect(eng.live).toBe(false);
    expect(metric(eng, "eng.ftf")).toMatchObject({ count: 4, value: 75, enough: true, score: 83 });
    expect(metric(eng, "eng.ack")).toMatchObject({ count: 4, value: 15 });
    expect(metric(eng, "eng.survey_quality")).toMatchObject({ count: 2, value: 50, enough: false, score: null });
    expect(metric(eng, "eng.resolved")).toMatchObject({ value: 4 });
    expect(eng.metrics.some((m) => m.key === "eng.sla")).toBe(true);
    expect(metric(eng, "eng.sla").count).toBe(0); // SLA targets are off for this organization
    expect(eng.notes.join(" ")).toContain("not measured");

    const noc = (await card(a.users.NOC_ENGINEER, "me")).body;
    expect(metric(noc, "noc.dispatch")).toMatchObject({ count: 10, value: 30 });
    expect(metric(noc, "noc.alarm_ack")).toMatchObject({ count: 2, enough: false }); // maintenance alarm not counted
    expect(metric(noc, "noc.alarms").value).toBe(3);

    const cs = (await card(a.users.CUSTOMER_SUPPORT, "me")).body;
    expect(metric(cs, "cs.triage")).toMatchObject({ count: 10, value: 10, score: 100 });
    expect(metric(cs, "cs.confirm")).toMatchObject({ count: 10, value: 30 });

    const planner = (await card(a.users.NETWORK_PLANNER, "me")).body;
    expect(metric(planner, "pl.punch")).toMatchObject({ count: 3, value: 66.7 });
    expect(metric(planner, "review.time")).toMatchObject({ count: 2, value: 90 });

    const sup = (await card(a.users.FIELD_SUPERVISOR, "me")).body;
    expect(metric(sup, "sup.team_ftf")).toMatchObject({ count: 10, value: 90 });
    expect(metric(sup, "sup.inspections_current").count).toBe(1);
  });

  it("shows the role average once three people have data", async () => {
    const eng = (await card(a.users.ENGINEER, "me")).body;
    expect(metric(eng, "eng.ftf").roleAverage).toBe(91.7); // (75 + 100 + 100) / 3
    // Only one NOC engineer: no average, so nobody can work out a colleague's figures.
    expect(metric((await card(a.users.NOC_ENGINEER, "me")).body, "noc.dispatch").roleAverage).toBeNull();
  });
});

describe("who sees and appraises whom", () => {
  it("staff see only their own scorecard; administrators have none", async () => {
    expect((await card(a.users.ENGINEER, a.users.NOC_ENGINEER.id)).status).toBe(404);
    expect((await card(a.users.NOC_ENGINEER, a.users.ENGINEER.id)).status).toBe(404);
    expect((await card(a.users.ORG_ADMIN, "me")).status).toBe(404);
    expect((await card(b.users.ORG_ADMIN, a.users.ENGINEER.id)).status).toBe(404);
    expect((await card(a.users.ENGINEER, "me", shiftPeriod(now, 1))).status).toBe(400);
  });

  it("supervisors appraise field engineers; administrators appraise everyone", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await team(request(`/api/kpi/team?period=${last}`)))!.status).toBe(403);
    await signInAs(a.users.FIELD_SUPERVISOR);
    const sup = await readJson<{ people: Array<{ user: { id: string; role: string } }> }>(await team(request(`/api/kpi/team?period=${last}`)));
    expect(new Set(sup.body.people.map((p) => p.user.role))).toEqual(new Set(["ENGINEER"]));
    expect(sup.body.people).toHaveLength(3);
    expect((await card(a.users.FIELD_SUPERVISOR, a.users.ENGINEER.id)).body.canAppraise).toBe(true);
    expect((await card(a.users.FIELD_SUPERVISOR, a.users.NOC_ENGINEER.id)).status).toBe(404);
    await signInAs(a.users.ORG_ADMIN);
    const admin = await readJson<{ people: Array<{ user: { role: string } }> }>(await team(request(`/api/kpi/team?period=${last}`)));
    expect(admin.body.people).toHaveLength(7);
  });
});

describe("leaving records out", () => {
  it("an appraiser leaves out a record with a reason; it can be counted again", async () => {
    const body = { userId: a.users.ENGINEER.id, entityType: "Incident", entityId: ids.reopened, reason: "Estate refused access twice" };
    await signInAs(a.users.NOC_ENGINEER);
    expect((await addExclusion(request("/api/kpi/exclusions", { body })))!.status).toBe(404);
    await signInAs(a.users.FIELD_SUPERVISOR);
    expect((await addExclusion(request("/api/kpi/exclusions", { body: { ...body, reason: "no" } })))!.status).toBe(400);
    const created = await readJson<{ id: string }>(await addExclusion(request("/api/kpi/exclusions", { body })));
    expect(created.status).toBe(201);
    expect((await addExclusion(request("/api/kpi/exclusions", { body })))!.status).toBe(409);
    const after = metric((await card(a.users.ENGINEER, "me")).body, "eng.ftf");
    expect(after).toMatchObject({ value: 100, count: 3, excludedCount: 1 });
    expect(after.samples.find((s) => s.entityId === ids.reopened)!.excluded).toBe(true);
    await signInAs(a.users.FIELD_SUPERVISOR);
    expect((await removeExclusion(request(`/api/kpi/exclusions/${created.body.id}`, { method: "DELETE" }), params({ id: created.body.id })))!.status).toBe(200);
    expect(metric((await card(a.users.ENGINEER, "me")).body, "eng.ftf").value).toBe(75);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: { in: ["KPI_EXCLUSION_ADDED", "KPI_EXCLUSION_REMOVED"] } } })).toBe(2);
  });
});

describe("appraisal", () => {
  const put = async (viewer: TestUser, userId: string, body: Record<string, unknown>) => {
    await signInAs(viewer);
    return readJson<{ status: string; error?: string }>(await appraise(request(`/api/kpi/people/${userId}/appraisal`, { method: "PUT", body }), params({ userId })));
  };
  const engId = () => a.users.ENGINEER.id;

  it("drafts are private; signing needs an ended month, a rating and a comment", async () => {
    expect((await put(a.users.FIELD_SUPERVISOR, engId(), { period: now, action: "sign", rating: 4, comment: "Good month overall." })).status).toBe(409);
    expect((await put(a.users.FIELD_SUPERVISOR, engId(), { period: last, action: "sign", rating: 4, comment: "ok" })).status).toBe(400);
    expect((await put(a.users.FIELD_SUPERVISOR, engId(), { period: last, action: "save", rating: 4, comment: "Draft thoughts" })).body.status).toBe("DRAFT");
    expect((await card(a.users.ENGINEER, "me")).body.appraisal).toBeNull();
    expect((await put(a.users.FIELD_SUPERVISOR, a.users.FIELD_SUPERVISOR.id, { period: last, action: "save", rating: 5 })).status).toBe(404);
  });

  it("signing freezes the figures; the person acknowledges and may respond", async () => {
    const signed = await put(a.users.FIELD_SUPERVISOR, engId(), { period: last, action: "sign", rating: 4, comment: "Quick to respond; one fix did not hold." });
    expect(signed.body.status).toBe("SIGNED");
    expect((await put(a.users.FIELD_SUPERVISOR, engId(), { period: last, action: "save", rating: 5 })).status).toBe(409);

    // A later change to the records does not alter a signed month.
    await signInAs(a.users.ORG_ADMIN);
    const ex = await readJson<{ id: string }>(await addExclusion(request("/api/kpi/exclusions", { body: { userId: engId(), entityType: "Incident", entityId: ids.reopened, reason: "Late correction by admin" } })));
    const mine = (await card(a.users.ENGINEER, "me")).body;
    expect(mine.frozen).toBe(true);
    expect(metric(mine, "eng.ftf").value).toBe(75);
    expect(mine.appraisal).toMatchObject({ status: "SIGNED", rating: 4 });
    expect(mine.canAcknowledge).toBe(true);
    await signInAs(a.users.ORG_ADMIN);
    await removeExclusion(request(`/api/kpi/exclusions/${ex.body.id}`, { method: "DELETE" }), params({ id: ex.body.id }));

    await signInAs(a.users.ENGINEER);
    expect((await readJson<{ pending: string[] }>(await pending())).body.pending).toEqual([last]);
    const ack = await readJson<{ staffAcknowledgedAt: string; staffComment: string }>(await acknowledge(request("/api/kpi/people/me/acknowledge", { body: { period: last, comment: "The reopened one was an estate access issue." } }), params({ userId: "me" })));
    expect(ack.status).toBe(200);
    expect(ack.body.staffComment).toContain("estate");
    expect((await acknowledge(request("/api/kpi/people/me/acknowledge", { body: { period: last } }), params({ userId: "me" })))!.status).toBe(409);
    expect((await readJson<{ pending: string[] }>(await pending())).body.pending).toEqual([]);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await acknowledge(request(`/api/kpi/people/${engId()}/acknowledge`, { body: { period: last } }), params({ userId: engId() })))!.status).toBe(403);
  });

  it("only an administrator reopens a signed appraisal", async () => {
    expect((await put(a.users.FIELD_SUPERVISOR, engId(), { period: last, action: "reopen" })).status).toBe(403);
    expect((await put(a.users.ORG_ADMIN, engId(), { period: last, action: "reopen" })).body.status).toBe("DRAFT");
    const mine = (await card(a.users.ENGINEER, "me")).body;
    expect(mine.appraisal).toBeNull();
    expect(mine.frozen).toBe(false);
    const actions = (await prisma.auditEvent.findMany({ where: { organizationId: a.id, action: { startsWith: "KPI_APPRAISAL" } }, select: { action: true } })).map((e) => e.action).sort();
    expect(actions).toEqual(["KPI_APPRAISAL_ACKNOWLEDGED", "KPI_APPRAISAL_REOPENED", "KPI_APPRAISAL_SAVED", "KPI_APPRAISAL_SIGNED"]);
  });
});

describe("targets", () => {
  it("everyone reads them; administrators change them, within sensible limits", async () => {
    await signInAs(a.users.ENGINEER);
    const list = await readJson<Array<{ role: string; metrics: Array<{ metric: string; target: number }> }>>(await getTargets());
    expect(list.body.find((r) => r.role === "ENGINEER")!.metrics.find((m) => m.metric === "eng.ftf")!.target).toBe(90);
    expect((await putTargets(request("/api/kpi/targets", { method: "PUT", body: { role: "ENGINEER", metrics: [] } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    const bad = (metrics: unknown) => putTargets(request("/api/kpi/targets", { method: "PUT", body: { role: "ENGINEER", metrics } }));
    expect((await bad([{ metric: "eng.ftf", target: 120, weight: 30, enabled: true }]))!.status).toBe(400);
    expect((await bad([{ metric: "noc.dispatch", target: 30, weight: 30, enabled: true }]))!.status).toBe(400);
    expect((await bad([{ metric: "eng.ftf", target: 80, weight: 0, enabled: true }, { metric: "eng.ack", target: 30, weight: 30, enabled: false }]))!.status).toBe(400);
    expect((await bad([{ metric: "eng.ftf", target: 75, weight: 30, enabled: true }]))!.status).toBe(200);
    expect(metric((await card(a.users.ENGINEER, "me")).body, "eng.ftf")).toMatchObject({ target: 75, score: 100 });
    // Other organizations keep the defaults.
    await signInAs(b.users.ENGINEER);
    const other = await readJson<Array<{ role: string; metrics: Array<{ metric: string; target: number }> }>>(await getTargets());
    expect(other.body.find((r) => r.role === "ENGINEER")!.metrics.find((m) => m.metric === "eng.ftf")!.target).toBe(90);
  });
});

describe("supervisor teams", () => {
  const assign = async (viewer: TestUser, userId: string, supervisorId: string | null) => {
    await signInAs(viewer);
    return (await setSupervisor(request(`/api/kpi/people/${userId}/supervisor`, { method: "PUT", body: { supervisorId } }), params({ userId })))!.status;
  };

  it("administrators place engineers in a supervisor's team; supervisors then see and answer for their own team", async () => {
    const u = await prisma.user.create({ data: { organizationId: a.id, email: `sup2-${a.tag}@it.invalid`, displayName: `Supervisor 2 ${a.tag}`, role: "FIELD_SUPERVISOR", passwordHash: "x" } });
    const sup2: TestUser = { id: u.id, email: u.email, name: u.displayName, organizationId: a.id, role: "FIELD_SUPERVISOR" };
    const eng = a.users.ENGINEER;
    expect(await assign(a.users.FIELD_SUPERVISOR, eng.id, sup2.id)).toBe(403);
    expect(await assign(a.users.ORG_ADMIN, a.users.NOC_ENGINEER.id, sup2.id)).toBe(409);
    expect(await assign(a.users.ORG_ADMIN, eng.id, a.users.NOC_ENGINEER.id)).toBe(400);
    expect(await assign(a.users.ORG_ADMIN, eng.id, b.users.FIELD_SUPERVISOR.id)).toBe(400);
    expect(await assign(a.users.ORG_ADMIN, eng.id, sup2.id)).toBe(200);

    // Supervisor 1 no longer appraises that engineer, but still the unassigned ones.
    await signInAs(a.users.FIELD_SUPERVISOR);
    const sup1Team = await readJson<{ people: Array<{ user: { id: string } }> }>(await team(request(`/api/kpi/team?period=${last}`)));
    expect(sup1Team.body.people.map((p) => p.user.id).sort()).toEqual(extra.map((e) => e.id).sort());
    expect((await card(a.users.FIELD_SUPERVISOR, eng.id)).status).toBe(404);
    expect((await card(sup2, eng.id)).body.canAppraise).toBe(true);

    // Team figures: supervisor 2 answers for the assigned engineer only; supervisor 1 for everyone unassigned.
    expect(metric((await card(sup2, "me")).body, "sup.team_ftf")).toMatchObject({ count: 4, value: 75 });
    expect(metric((await card(a.users.FIELD_SUPERVISOR, "me")).body, "sup.team_ftf")).toMatchObject({ count: 6, value: 100 });

    // The administrator sees supervisors to choose from, and the assignment.
    await signInAs(a.users.ORG_ADMIN);
    const adminTeam = await readJson<{ supervisors: Array<{ id: string }>; people: Array<{ user: { id: string; supervisorId: string | null } }> }>(await team(request(`/api/kpi/team?period=${last}`)));
    expect(adminTeam.body.supervisors.map((s) => s.id).sort()).toEqual([a.users.FIELD_SUPERVISOR.id, sup2.id].sort());
    expect(adminTeam.body.people.find((p) => p.user.id === eng.id)!.user.supervisorId).toBe(sup2.id);
    expect(await assign(a.users.ORG_ADMIN, eng.id, null)).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "KPI_SUPERVISOR_CHANGED" } })).toBe(2);
  });
});

describe("year history and HR export", () => {
  it("summarizes signed months for the person and their appraisers", async () => {
    const other = extra[0];
    await signInAs(a.users.ORG_ADMIN);
    const signed = await appraise(request(`/api/kpi/people/${other.id}/appraisal`, { method: "PUT", body: { period: last, action: "sign", rating: 5, comment: "=SUM(A1:A9) excellent, every fix held." } }), params({ userId: other.id }));
    expect(signed!.status).toBe(200);
    const year = last.slice(0, 4);
    await signInAs(other);
    const mine = await readJson<{ months: Array<{ period: string; signed: boolean; rating: number | null }>; total: { signedMonths: number; averageRating: number | null } }>(await history(request(`/api/kpi/people/me/history?year=${year}`), params({ userId: "me" })));
    expect(mine.body.months.find((m) => m.period === last)).toMatchObject({ signed: true, rating: 5 });
    expect(mine.body.total).toMatchObject({ signedMonths: 1, averageRating: 5 });
    expect((await history(request(`/api/kpi/people/${a.users.ENGINEER.id}/history?year=${year}`), params({ userId: a.users.ENGINEER.id })))!.status).toBe(404);
    expect((await history(request("/api/kpi/people/me/history?year=abc"), params({ userId: "me" })))!.status).toBe(400);
  });

  it("exports signed appraisals as safe CSV for administrators only", async () => {
    const year = last.slice(0, 4);
    await signInAs(a.users.FIELD_SUPERVISOR);
    expect((await exportCsv(request(`/api/kpi/export?year=${year}`)))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await exportCsv(request("/api/kpi/export")))!.status).toBe(400);
    const res = (await exportCsv(request(`/api/kpi/export?year=${year}`)))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain(`fiberops-appraisals-${year}.csv`);
    const text = await res.text();
    const lines = text.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Month,Name,Email,Role,Overall score (advisory),Rating,Rating meaning,Appraiser,Signed,Acknowledged,Appraiser comment,Staff response");
    expect(lines).toHaveLength(2); // the engineer's appraisal was reopened (draft): never exported
    expect(lines[1]).toContain(extra[0].name);
    expect(lines[1]).toContain("\"'=SUM(A1:A9) excellent");
    await signInAs(b.users.ORG_ADMIN);
    expect((await (await exportCsv(request(`/api/kpi/export?year=${year}`)))!.text()).trim().split("\r\n")).toHaveLength(1);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "KPI_APPRAISALS_EXPORTED" } })).toBe(1);
  });
});
