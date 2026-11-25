import { incidentSamples, surveySamples, type HistoryEvent } from "@/lib/kpi/attribution";
import { computeMetrics, isKpiRole, overallScore, resolveTargets, roleAverages, type KpiRole, type MetricResult, type Sample } from "@/lib/kpi/catalog";
import { periodRange } from "@/lib/kpi/periods";
import { normalizeClosureProfile } from "@/lib/closure";
import { orgModules } from "@/lib/modules";
import { calculateBusinessMinutes, isValidWorkSchedule } from "@/lib/incident-sla";
import { prisma } from "@/lib/prisma";

/**
 * Builds every staff member's KPI scorecard for one month from records the app
 * already keeps (incident and survey history in the audit log, alarms, closure
 * inspections, punch items, project stages). Nothing extra is typed in by staff.
 */

const INCIDENT_ACTIONS = [
  "INCIDENT_SENT_TO_NOC", "INCIDENT_SENT_TO_ENGINEERING", "INCIDENT_NOC_RESOLVED", "INCIDENT_ACKNOWLEDGED", "INCIDENT_ENGINEER_RESOLVED",
  "INCIDENT_REOPENED", "INCIDENT_CUSTOMER_CONTACT_LOGGED", "INCIDENT_CUSTOMER_CONFIRMED", "INCIDENT_CLOSED_BY_CUSTOMER_CONFIRMATION",
];
const SURVEY_ACTIONS = ["SURVEY_SUBMITTED", "SURVEY_VERIFIED", "SURVEY_NEEDS_ATTENTION"];
const DEFAULT_TIME_ZONE = "Africa/Lagos";

export type Scorecard = {
  user: { id: string; displayName: string; role: KpiRole; isActive: boolean; supervisorId: string | null };
  metrics: MetricResult[];
  overall: { score: number | null; coverage: number; suggestedRating: number | null };
};

export async function kpiTimeZone(organizationId: string) {
  const policy = await prisma.incidentSlaPolicy.findUnique({ where: { organizationId }, select: { timeZone: true } });
  return policy?.timeZone || process.env.P5_TIME_ZONE?.trim() || DEFAULT_TIME_ZONE;
}

export async function buildScorecards(organizationId: string, period: string, now = new Date()) {
  const on = new Set<string>(await orgModules(organizationId));
  const nmsEnabled = on.has("monitoring");
  const policy = await prisma.incidentSlaPolicy.findUnique({ where: { organizationId }, include: { targets: true } });
  const timeZone = policy?.timeZone || process.env.P5_TIME_ZONE?.trim() || DEFAULT_TIME_ZONE;
  const range = periodRange(period, timeZone);
  const evalAt = new Date(Math.min(range.end.getTime() - 1, now.getTime()));
  const live = now < range.end;
  const notes: string[] = [];

  const schedule = policy && policy.timeZone && policy.startTime && policy.endTime ? { timeZone: policy.timeZone, workingDays: policy.workingDays, startTime: policy.startTime, endTime: policy.endTime } : null;
  const workingTime = !!(policy?.enabled && schedule && isValidWorkSchedule(schedule));
  const minutes = (from: Date, to: Date) => (workingTime ? calculateBusinessMinutes(from, to, schedule!) : Math.max(0, (to.getTime() - from.getTime()) / 60_000));
  const slaTargetMinutes = (severity: string) => (policy?.enabled ? policy.targets.find((t) => t.severity === severity)?.targetMinutes ?? null : null);
  notes.push(workingTime ? "Times are working time (incident SLA working hours)." : "Times are clock time: incident SLA working hours are not set.");
  if (!policy?.enabled) notes.push("\"Fixed within SLA\" is not measured until incident SLA targets are turned on.");

  const [users, overrides, exclusions] = await Promise.all([
    prisma.user.findMany({ where: { organizationId }, select: { id: true, displayName: true, role: true, isActive: true, supervisorId: true } }),
    prisma.kpiTarget.findMany({ where: { organizationId } }),
    prisma.kpiExclusion.findMany({ where: { organizationId }, select: { id: true, userId: true, entityType: true, entityId: true, reason: true } }),
  ]);
  const fieldSupervisors = users.filter((u) => u.role === "FIELD_SUPERVISOR" && u.isActive).map((u) => u.id);
  // A supervisor's team is the engineers assigned to them. Supervisors with nobody assigned yet
  // answer for every engineer who has no supervisor (the whole field team until teams are set up).
  const assigned = new Map(users.filter((u) => u.supervisorId && fieldSupervisors.includes(u.supervisorId)).map((u) => [u.id, u.supervisorId!]));
  const withTeam = new Set(assigned.values());
  const unassignedSupervisors = fieldSupervisors.filter((id) => !withTeam.has(id));
  const supervisorsOf = (engineerId: string) => (assigned.has(engineerId) ? [assigned.get(engineerId)!] : unassignedSupervisors);

  // History of the incidents and surveys that had a step this month (earlier steps are needed to time it).
  const touched = async (entityType: string, actions: string[]) => (await prisma.auditEvent.findMany({
    where: { organizationId, entityType, action: { in: actions }, createdAt: { gte: range.start, lt: range.end } }, select: { entityId: true }, distinct: ["entityId"],
  })).map((e) => e.entityId);
  const history = async (entityType: string, ids: string[], actions: string[]): Promise<HistoryEvent[]> => (ids.length ? await prisma.auditEvent.findMany({
    where: { organizationId, entityType, entityId: { in: ids }, action: { in: actions }, createdAt: { lte: now } },
    select: { entityId: true, action: true, actorId: true, createdAt: true },
  }) : []).map((e) => ({ entityId: e.entityId, action: e.action, actorId: e.actorId, at: e.createdAt }));

  const [incidentIds, surveyIds] = await Promise.all([touched("Incident", INCIDENT_ACTIONS), touched("AssetSurvey", SURVEY_ACTIONS)]);
  const [incidentEvents, incidents, surveyEvents, surveys] = await Promise.all([
    history("Incident", incidentIds, INCIDENT_ACTIONS),
    incidentIds.length ? prisma.incident.findMany({ where: { organizationId, id: { in: incidentIds } }, select: { id: true, severity: true, createdAt: true, title: true, asset: { select: { code: true } } } }) : [],
    history("AssetSurvey", surveyIds, SURVEY_ACTIONS),
    surveyIds.length ? prisma.assetSurvey.findMany({ where: { organizationId, id: { in: surveyIds } }, select: { id: true, title: true, asset: { select: { code: true } } } }) : [],
  ]);

  const samples: Sample[] = [
    ...incidentSamples(incidents.map((i) => ({ id: i.id, severity: i.severity, createdAt: i.createdAt, label: `${i.asset?.code ?? "Incident"} · ${i.title}` })), incidentEvents, { range, minutes, slaTargetMinutes, supervisorsOf }),
    ...surveySamples(surveys.map((s) => ({ id: s.id, label: `${s.asset.code} · ${s.title}` })), surveyEvents, { range, minutes }),
  ];

  // Alarms: clock time, critical and major only, not those held back.
  if (nmsEnabled) {
    const alarms = await prisma.nmsAlarm.findMany({
      where: { organizationId, acknowledgedById: { not: null }, acknowledgedAt: { gte: range.start, lt: range.end } },
      select: { id: true, title: true, severity: true, openedAt: true, acknowledgedAt: true, acknowledgedById: true, suppressedReason: true },
    });
    for (const a of alarms) {
      const base = { userId: a.acknowledgedById!, entityType: "NmsAlarm" as const, entityId: a.id, label: a.title, at: a.acknowledgedAt!.toISOString() };
      samples.push({ ...base, metric: "noc.alarms", value: 1 });
      if ((a.severity === "CRITICAL" || a.severity === "MAJOR") && !a.suppressedReason) samples.push({ ...base, metric: "noc.alarm_ack", value: Math.max(0, (a.acknowledgedAt!.getTime() - a.openedAt.getTime()) / 60_000) });
    }
  }

  // Closure inspections recorded, and closures inspected within cadence at the end of the month.
  const [inspections, closures, stages, punchItems] = await Promise.all([
    prisma.closureInspection.findMany({ where: { organizationId, inspectedAt: { gte: range.start, lt: range.end }, inspectedBy: { not: null } }, select: { id: true, inspectedBy: true, inspectedAt: true, closure: { select: { code: true } } } }),
    fieldSupervisors.length ? prisma.asset.findMany({ where: { organizationId, type: "CLOSURE", status: { not: "RETIRED" }, createdAt: { lte: evalAt } }, select: { id: true, code: true, name: true, createdAt: true, properties: true } }) : [],
    prisma.projectStage.findMany({ where: { organizationId, completedAt: { gte: range.start, lt: range.end }, completedBy: { not: null } }, select: { id: true, name: true, completedAt: true, completedBy: true, project: { select: { code: true } } } }),
    prisma.projectPunchItem.findMany({ where: { organizationId, assignedTo: { not: null }, dueDate: { gte: dateOnly(period, 0), lt: dateOnly(period, 1) } }, select: { id: true, description: true, dueDate: true, status: true, closedAt: true, assignedTo: true, project: { select: { code: true } } } }),
  ]);
  for (const i of inspections) samples.push({ metric: "inspections", userId: i.inspectedBy!, entityType: "ClosureInspection", entityId: i.id, label: i.closure.code, at: i.inspectedAt.toISOString(), value: 1 });
  if (closures.length) {
    const last = await prisma.closureInspection.groupBy({ by: ["closureId"], where: { organizationId, closureId: { in: closures.map((c) => c.id) }, inspectedAt: { lte: evalAt } }, _max: { inspectedAt: true } });
    const lastBy = new Map(last.map((l) => [l.closureId, l._max.inspectedAt]));
    for (const c of closures) {
      const cadenceMs = normalizeClosureProfile((c.properties as Record<string, unknown> | null)?.closure).inspectionCadenceDays * 86_400_000;
      const since = lastBy.get(c.id) ?? c.createdAt;
      const current = evalAt.getTime() - since.getTime() <= cadenceMs;
      for (const supervisor of fieldSupervisors) samples.push({ metric: "sup.inspections_current", userId: supervisor, entityType: "Asset", entityId: c.id, label: `${c.code} · ${c.name}`, at: evalAt.toISOString(), value: current ? 1 : 0 });
    }
  }
  for (const s of stages) samples.push({ metric: "pl.stages", userId: s.completedBy!, entityType: "ProjectStage", entityId: s.id, label: `${s.project.code} · ${s.name}`, at: s.completedAt!.toISOString(), value: 1 });
  for (const p of punchItems) {
    if (p.status === "WAIVED") continue;
    const dueEnd = p.dueDate!.getTime() + 86_400_000;
    const closedOnTime = p.status === "CLOSED" && !!p.closedAt && p.closedAt.getTime() < dueEnd;
    // Not yet due and still open: not counted yet.
    if (!closedOnTime && dueEnd > now.getTime()) continue;
    samples.push({ metric: "pl.punch", userId: p.assignedTo!, entityType: "ProjectPunchItem", entityId: p.id, label: `${p.project.code} · ${p.description}`, at: p.dueDate!.toISOString(), value: closedOnTime ? 1 : 0 });
  }

  // Scorecards, then role averages.
  const cards: Scorecard[] = [];
  for (const u of users) {
    if (!isKpiRole(u.role)) continue;
    if (!u.isActive && !samples.some((s) => s.userId === u.id)) continue;
    const metrics = computeMetrics(u.id, u.role, samples, resolveTargets(u.role, on, overrides), exclusions, on);
    cards.push({ user: { id: u.id, displayName: u.displayName, role: u.role, isActive: u.isActive, supervisorId: u.supervisorId }, metrics, overall: overallScore(metrics) });
  }
  const roles = new Set(cards.map((c) => c.user.role));
  for (const r of roles) {
    const ofRole = cards.filter((c) => c.user.role === r && c.user.isActive);
    const averages = roleAverages(ofRole.map((c) => c.metrics));
    for (const card of cards.filter((c) => c.user.role === r)) for (const m of card.metrics) m.roleAverage = averages.get(m.key) ?? null;
  }
  return { period, timeZone, start: range.start.toISOString(), end: range.end.toISOString(), live, notes, cards };
}

/** Punch due dates are calendar dates (stored at UTC midnight). */
function dateOnly(period: string, addMonths: number) {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + addMonths, 1));
}
