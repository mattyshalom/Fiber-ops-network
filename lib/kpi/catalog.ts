/**
 * Staff KPI catalogue (docs/kpi.md). Pure; shared by the server and the browser.
 *
 * Principles agreed with the business:
 *  - Outcome-based: quality and timeliness are scored; volume ("how many") is shown
 *    as context but never scored, because it depends on what work someone is given.
 *  - Role-normalised: each role is scored only on what that role controls.
 *  - A metric needs MIN_SAMPLES records in the month before it is scored.
 *  - The overall score is advisory; the appraiser's 1–5 rating is the appraisal.
 */

export const KPI_ROLES = ["ENGINEER", "FIELD_SUPERVISOR", "NOC_ENGINEER", "CUSTOMER_SUPPORT", "NETWORK_PLANNER"] as const;
export type KpiRole = (typeof KPI_ROLES)[number];
export const isKpiRole = (role: string): role is KpiRole => (KPI_ROLES as readonly string[]).includes(role);

export const KPI_ROLE_LABEL: Record<KpiRole, string> = {
  ENGINEER: "Field engineer", FIELD_SUPERVISOR: "Field supervisor", NOC_ENGINEER: "NOC engineer", CUSTOMER_SUPPORT: "Customer support", NETWORK_PLANNER: "Network planner",
};

export const MIN_SAMPLES = 3;
/** Role averages are shown only when at least this many people have data, so nobody's figures can be worked out. */
export const MIN_PEOPLE_FOR_AVERAGE = 3;

/**
 * rate  — share of records that met the bar (samples are 1 or 0), shown as %.
 * time  — median minutes; working time when incident SLA working hours are set, otherwise clock time
 *         (alarm acknowledgement is always clock time: the NOC watches round the clock).
 * count — workload, not scored.
 */
export type MetricKind = "rate" | "time" | "count";
export type EntityType = "Incident" | "AssetSurvey" | "NmsAlarm" | "ProjectPunchItem" | "Asset" | "ClosureInspection" | "ProjectStage";

export type MetricDef = {
  key: string;
  label: string;
  description: string;
  kind: MetricKind;
  /** Default target (percent for rate, minutes for time) and weight per role. */
  roles: Partial<Record<KpiRole, { target: number; weight: number }>>;
  needsNms?: boolean;
};

const role = (target: number, weight: number) => ({ target, weight });

export const METRICS: MetricDef[] = [
  // Field engineers
  { key: "eng.sla", kind: "rate", label: "Fixed within SLA", description: "Incidents I resolved within the incident's SLA target, counted from when it was dispatched to engineering.", roles: { ENGINEER: role(85, 35) } },
  { key: "eng.ftf", kind: "rate", label: "First-time fix", description: "Incidents I resolved that the customer did not report as still down afterwards.", roles: { ENGINEER: role(90, 30) } },
  { key: "eng.ack", kind: "time", label: "Time to acknowledge", description: "From dispatch to engineering until I acknowledged the incident (median).", roles: { ENGINEER: role(30, 15) } },
  { key: "eng.survey_quality", kind: "rate", label: "Surveys verified first time", description: "Surveys I submitted that the reviewer verified rather than sent back.", roles: { ENGINEER: role(90, 20) } },
  // Field supervisors: the field team's outcomes
  { key: "sup.team_sla", kind: "rate", label: "Field team fixed within SLA", description: "All field engineers' incidents resolved within SLA, counted from dispatch.", roles: { FIELD_SUPERVISOR: role(85, 40) } },
  { key: "sup.team_ftf", kind: "rate", label: "Field team first-time fix", description: "All field engineers' fixes that held.", roles: { FIELD_SUPERVISOR: role(90, 30) } },
  { key: "sup.inspections_current", kind: "rate", label: "Closure inspections up to date", description: "Closures inspected within their inspection cadence, at the end of the month.", roles: { FIELD_SUPERVISOR: role(90, 30) } },
  // NOC
  { key: "noc.alarm_ack", kind: "time", label: "Critical/major alarm acknowledged", description: "From a critical or major alarm opening until I acknowledged it (median, clock time). Alarms held back by maintenance or an upstream failure are not counted.", roles: { NOC_ENGINEER: role(10, 30) }, needsNms: true },
  { key: "noc.dispatch", kind: "time", label: "Time to dispatch or resolve", description: "From an incident reaching the NOC until I dispatched it to engineering or resolved it remotely (median).", roles: { NOC_ENGINEER: role(30, 30) } },
  { key: "noc.ftf", kind: "rate", label: "Remote fixes that held", description: "Incidents I resolved from the NOC that the customer did not report as still down.", roles: { NOC_ENGINEER: role(90, 20) } },
  // Survey reviewers (NOC and planners)
  { key: "review.time", kind: "time", label: "Survey review time", description: "From a survey being submitted until I verified it or sent it back (median).", roles: { NOC_ENGINEER: role(480, 20), NETWORK_PLANNER: role(480, 50) } },
  // Customer support
  { key: "cs.triage", kind: "time", label: "Time to triage", description: "From an incident being reported (or reopened) until I passed it to the NOC (median).", roles: { CUSTOMER_SUPPORT: role(15, 50) } },
  { key: "cs.confirm", kind: "time", label: "Time to confirm with the customer", description: "From an incident being resolved until I first contacted the customer about it (median).", roles: { CUSTOMER_SUPPORT: role(60, 50) } },
  // Planners
  { key: "pl.punch", kind: "rate", label: "Punch items closed on time", description: "Project punch items assigned to me and due this month that were closed by their due date.", roles: { NETWORK_PLANNER: role(90, 50) } },

  // Workload (shown, not scored)
  { key: "eng.resolved", kind: "count", label: "Incidents resolved", description: "Incidents I resolved in the field.", roles: { ENGINEER: role(0, 0) } },
  { key: "eng.surveys", kind: "count", label: "Surveys submitted", description: "Surveys I submitted for review.", roles: { ENGINEER: role(0, 0), FIELD_SUPERVISOR: role(0, 0) } },
  { key: "inspections", kind: "count", label: "Closure inspections", description: "Closure inspections I recorded.", roles: { ENGINEER: role(0, 0), FIELD_SUPERVISOR: role(0, 0) } },
  { key: "noc.handled", kind: "count", label: "Incidents handled", description: "Incidents I dispatched or resolved from the NOC.", roles: { NOC_ENGINEER: role(0, 0) } },
  { key: "noc.alarms", kind: "count", label: "Alarms acknowledged", description: "Alarms of any severity I acknowledged.", roles: { NOC_ENGINEER: role(0, 0) }, needsNms: true },
  { key: "review.count", kind: "count", label: "Surveys reviewed", description: "Surveys I verified or sent back.", roles: { NOC_ENGINEER: role(0, 0), NETWORK_PLANNER: role(0, 0) } },
  { key: "cs.contacts", kind: "count", label: "Customer contacts logged", description: "Calls, messages and confirmations I recorded on incidents.", roles: { CUSTOMER_SUPPORT: role(0, 0) } },
  { key: "cs.closed", kind: "count", label: "Incidents closed with the customer", description: "Incidents closed after I confirmed service with the customer.", roles: { CUSTOMER_SUPPORT: role(0, 0) } },
  { key: "pl.stages", kind: "count", label: "Project stages completed", description: "Project stages I marked complete.", roles: { NETWORK_PLANNER: role(0, 0) } },
];

export const METRIC_BY_KEY = new Map(METRICS.map((m) => [m.key, m]));
/** The module a measure's records come from (docs/p11-modules.md §6): measures of switched-off modules are not shown. */
export const metricModule = (key: string): "incidents" | "network" | "monitoring" =>
  key.startsWith("noc.alarm") ? "monitoring" : /survey|review|inspection|^pl\./.test(key) ? "network" : "incidents";
/** Which modules are on: a set of module keys, or (older callers) just whether monitoring is on. */
export type KpiModules = boolean | ReadonlySet<string>;
const moduleOn = (on: KpiModules, module: string) => typeof on === "boolean" ? module !== "monitoring" || on : on.has(module);
export const metricsForRole = (r: KpiRole, on: KpiModules) => METRICS.filter((m) => m.roles[r] && (!m.needsNms || moduleOn(on, "monitoring")) && moduleOn(on, metricModule(m.key)));

export type TargetSetting = { target: number; weight: number; enabled: boolean };
export type TargetOverride = { role: string; metric: string; target: number; weight: number; enabled: boolean };

/** Defaults overlaid with the organization's own settings. */
export function resolveTargets(r: KpiRole, nmsEnabled: KpiModules, overrides: TargetOverride[]): Map<string, TargetSetting> {
  const map = new Map<string, TargetSetting>();
  for (const m of metricsForRole(r, nmsEnabled)) {
    const base = m.roles[r]!;
    const o = overrides.find((x) => x.role === r && x.metric === m.key);
    map.set(m.key, m.kind === "count" ? { target: 0, weight: 0, enabled: true } : o ? { target: o.target, weight: o.weight, enabled: o.enabled } : { ...base, enabled: true });
  }
  return map;
}

/** One record feeding one metric for one person. `value` is minutes (time), 1/0 (rate) or 1 (count). */
export type Sample = { metric: string; userId: string; entityType: EntityType; entityId: string; label: string; at: string; value: number };

export function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Metric value from its counted samples: % for rate, median minutes for time, number for count. */
export function metricValue(kind: MetricKind, values: number[]) {
  if (kind === "count") return values.length;
  if (!values.length) return null;
  if (kind === "rate") return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 1000) / 10;
  return Math.round(median(values)! * 10) / 10;
}

/** 0–100 against the target: at or better than target = 100; worse = proportionally less. */
export function scoreAgainstTarget(kind: MetricKind, value: number | null, target: number) {
  if (value === null || kind === "count") return null;
  if (kind === "rate") return target <= 0 ? 100 : Math.max(0, Math.min(100, Math.round((value / target) * 100)));
  if (value <= target) return 100;
  return Math.max(0, Math.round((target / value) * 100));
}

export type MetricResult = {
  key: string; label: string; description: string; kind: MetricKind;
  target: number; weight: number; enabled: boolean;
  count: number; excludedCount: number; value: number | null; score: number | null; enough: boolean;
  roleAverage: number | null;
  samples: Array<Sample & { excluded: boolean; exclusionId: string | null; reason: string | null }>;
};

export type Exclusion = { id: string; userId: string; entityType: string; entityId: string; reason: string };

export function computeMetrics(userId: string, r: KpiRole, samples: Sample[], targets: Map<string, TargetSetting>, exclusions: Exclusion[], nmsEnabled: KpiModules): MetricResult[] {
  const mine = samples.filter((s) => s.userId === userId);
  return metricsForRole(r, nmsEnabled).map((def) => {
    const setting = targets.get(def.key)!;
    const rows = mine.filter((s) => s.metric === def.key).sort((a, b) => a.at.localeCompare(b.at)).map((s) => {
      const ex = exclusions.find((e) => e.userId === userId && e.entityType === s.entityType && e.entityId === s.entityId);
      return { ...s, excluded: !!ex, exclusionId: ex?.id ?? null, reason: ex?.reason ?? null };
    });
    const counted = rows.filter((s) => !s.excluded).map((s) => s.value);
    const value = metricValue(def.kind, counted);
    const enough = def.kind === "count" || counted.length >= MIN_SAMPLES;
    return {
      key: def.key, label: def.label, description: def.description, kind: def.kind,
      target: setting.target, weight: setting.weight, enabled: setting.enabled,
      count: counted.length, excludedCount: rows.length - counted.length, value,
      score: enough && setting.enabled ? scoreAgainstTarget(def.kind, value, setting.target) : null,
      enough, roleAverage: null, samples: rows,
    };
  });
}

/** Weighted average of the scored metrics. `coverage` = share of the role's weight that had enough data. */
export function overallScore(metrics: MetricResult[]) {
  const scored = metrics.filter((m) => m.kind !== "count" && m.enabled && m.weight > 0);
  const total = scored.reduce((sum, m) => sum + m.weight, 0);
  const used = scored.filter((m) => m.score !== null);
  const usedWeight = used.reduce((sum, m) => sum + m.weight, 0);
  if (!usedWeight) return { score: null, coverage: 0, suggestedRating: null };
  const score = Math.round(used.reduce((sum, m) => sum + m.score! * m.weight, 0) / usedWeight);
  return { score, coverage: total ? Math.round((usedWeight / total) * 100) : 0, suggestedRating: suggestedRating(score) };
}

/** A starting point for the appraiser, never applied automatically. */
export function suggestedRating(score: number) {
  return score >= 90 ? 5 : score >= 75 ? 4 : score >= 60 ? 3 : score >= 40 ? 2 : 1;
}

export const RATING_LABEL: Record<number, string> = { 5: "Outstanding", 4: "Exceeds expectations", 3: "Meets expectations", 2: "Needs improvement", 1: "Unsatisfactory" };

/** Role average per metric, from the people of that role who had enough data (at least MIN_PEOPLE_FOR_AVERAGE). */
export function roleAverages(results: MetricResult[][]) {
  const byKey = new Map<string, number[]>();
  for (const metrics of results) for (const m of metrics) if (m.kind !== "count" && m.enough && m.value !== null) byKey.set(m.key, [...(byKey.get(m.key) ?? []), m.value]);
  const out = new Map<string, number>();
  for (const [key, values] of byKey) if (values.length >= MIN_PEOPLE_FOR_AVERAGE) out.set(key, Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10);
  return out;
}

export function formatMetricValue(kind: MetricKind, value: number | null) {
  if (value === null) return "—";
  if (kind === "rate") return `${value}%`;
  if (kind === "count") return String(value);
  if (value < 60) return `${Math.round(value)} min`;
  if (value < 60 * 48) return `${Math.round((value / 60) * 10) / 10} h`;
  return `${Math.round((value / 1440) * 10) / 10} days`;
}
