import { describe, expect, it } from "vitest";
import { incidentSamples, surveySamples, type HistoryEvent } from "@/lib/kpi/attribution";
import { computeMetrics, formatMetricValue, metricValue, overallScore, resolveTargets, roleAverages, scoreAgainstTarget, suggestedRating, type Sample } from "@/lib/kpi/catalog";
import { currentPeriod, periodRange, shiftPeriod } from "@/lib/kpi/periods";

const t = (iso: string) => new Date(`2026-11-${iso}Z`);
const range = { start: t("01T00:00:00"), end: new Date("2026-12-01T00:00:00Z") };
const clock = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 60_000;
const ev = (entityId: string, action: string, actorId: string, at: string): HistoryEvent => ({ entityId, action, actorId, at: t(at) });

describe("scoring", () => {
  it("scores rates and times against targets", () => {
    expect(scoreAgainstTarget("rate", 90, 90)).toBe(100);
    expect(scoreAgainstTarget("rate", 99, 90)).toBe(100);
    expect(scoreAgainstTarget("rate", 45, 90)).toBe(50);
    expect(scoreAgainstTarget("time", 20, 30)).toBe(100);
    expect(scoreAgainstTarget("time", 60, 30)).toBe(50);
    expect(scoreAgainstTarget("count", 5, 0)).toBeNull();
    expect(scoreAgainstTarget("rate", null, 90)).toBeNull();
  });

  it("uses percentages for rates and the median for times", () => {
    expect(metricValue("rate", [1, 1, 0])).toBe(66.7);
    expect(metricValue("time", [5, 100, 7])).toBe(7);
    expect(metricValue("time", [5, 7, 9, 100])).toBe(8);
    expect(metricValue("count", [1, 1])).toBe(2);
    expect(metricValue("rate", [])).toBeNull();
  });

  it("weights only metrics with enough records, and suggests (never sets) a rating", () => {
    const targets = resolveTargets("ENGINEER", false, []);
    const s = (metric: string, value: number, id: string): Sample => ({ metric, userId: "u", entityType: "Incident", entityId: id, label: id, at: "2026-11-02T10:00:00Z", value });
    const samples = [s("eng.ftf", 1, "a"), s("eng.ftf", 1, "b"), s("eng.ftf", 0, "c"), s("eng.ftf", 1, "d"), s("eng.ack", 10, "a"), s("eng.ack", 20, "b")];
    const metrics = computeMetrics("u", "ENGINEER", samples, targets, [], false);
    const ftf = metrics.find((m) => m.key === "eng.ftf")!;
    expect(ftf).toMatchObject({ value: 75, enough: true, score: 83 });
    expect(metrics.find((m) => m.key === "eng.ack")).toMatchObject({ enough: false, score: null, count: 2 });
    const overall = overallScore(metrics);
    expect(overall.score).toBe(83);
    expect(overall.coverage).toBe(30); // eng.ftf weight 30 of 100
    expect(overall.suggestedRating).toBe(4);
    expect(suggestedRating(95)).toBe(5);
    expect(suggestedRating(10)).toBe(1);
  });

  it("leaves excluded records out and the organization's targets override defaults", () => {
    const targets = resolveTargets("ENGINEER", false, [{ role: "ENGINEER", metric: "eng.ftf", target: 50, weight: 10, enabled: true }]);
    expect(targets.get("eng.ftf")).toEqual({ target: 50, weight: 10, enabled: true });
    const samples: Sample[] = ["a", "b", "c", "d"].map((id, i) => ({ metric: "eng.ftf", userId: "u", entityType: "Incident", entityId: id, label: id, at: "2026-11-02T10:00:00Z", value: i === 0 ? 0 : 1 }));
    const [ftf] = computeMetrics("u", "ENGINEER", samples, targets, [{ id: "x", userId: "u", entityType: "Incident", entityId: "a", reason: "estate refused access" }], false).filter((m) => m.key === "eng.ftf");
    expect(ftf).toMatchObject({ value: 100, count: 3, excludedCount: 1 });
    expect(ftf.samples.find((s) => s.entityId === "a")).toMatchObject({ excluded: true, reason: "estate refused access" });
  });

  it("shows a role average only when at least three people have data", () => {
    const m = (value: number) => [{ key: "eng.ftf", kind: "rate", enough: true, value }] as never;
    expect(roleAverages([m(80), m(90)]).get("eng.ftf")).toBeUndefined();
    expect(roleAverages([m(80), m(90), m(100)]).get("eng.ftf")).toBe(90);
  });

  it("hides NOC alarm metrics when monitoring is off", () => {
    expect(resolveTargets("NOC_ENGINEER", false, []).has("noc.alarm_ack")).toBe(false);
    expect(resolveTargets("NOC_ENGINEER", true, []).has("noc.alarm_ack")).toBe(true);
  });

  it("shows only the measures of the organization's modules (docs/p11-modules.md §6)", () => {
    const nocOnly = resolveTargets("NOC_ENGINEER", new Set(["core", "monitoring", "incidents"]), []);
    expect(nocOnly.has("noc.alarm_ack")).toBe(true);
    expect(nocOnly.has("noc.dispatch")).toBe(true);
    expect(nocOnly.has("review.time")).toBe(false); // surveys need the network module
    const mapsOnly = resolveTargets("ENGINEER", new Set(["core", "network"]), []);
    expect([...mapsOnly.keys()].sort()).toEqual(["eng.survey_quality", "eng.surveys", "inspections"]);
  });

  it("formats values", () => {
    expect(formatMetricValue("time", 12.4)).toBe("12 min");
    expect(formatMetricValue("time", 150)).toBe("2.5 h");
    expect(formatMetricValue("rate", 87.5)).toBe("87.5%");
    expect(formatMetricValue("rate", null)).toBe("—");
  });
});

describe("months", () => {
  it("starts months at local midnight", () => {
    const lagos = periodRange("2026-11", "Africa/Lagos");
    expect(lagos.start.toISOString()).toBe("2026-10-31T23:00:00.000Z");
    expect(lagos.end.toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(periodRange("2026-12", "UTC").end.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(periodRange("2026-03", "Europe/London").end.toISOString()).toBe("2026-03-31T23:00:00.000Z");
    expect(() => periodRange("2026-13", "UTC")).toThrow();
  });
  it("moves between months", () => {
    expect(shiftPeriod("2026-01", -1)).toBe("2025-12");
    expect(shiftPeriod("2026-12", 1)).toBe("2027-01");
    expect(currentPeriod("Africa/Lagos", new Date("2026-11-30T23:30:00Z"))).toBe("2026-12");
  });
});

describe("incident attribution", () => {
  const incident = { id: "i1", severity: "HIGH", createdAt: t("02T08:00:00"), label: "FAT-1 · No service" };
  const ctx = { range, minutes: clock, slaTargetMinutes: () => 240, supervisorsOf: () => ["sup"] };

  it("credits each step to the person who did it", () => {
    const samples = incidentSamples([incident], [
      ev("i1", "INCIDENT_SENT_TO_NOC", "cs", "02T08:10:00"),
      ev("i1", "INCIDENT_SENT_TO_ENGINEERING", "noc", "02T08:40:00"),
      ev("i1", "INCIDENT_ACKNOWLEDGED", "eng", "02T08:55:00"),
      ev("i1", "INCIDENT_ENGINEER_RESOLVED", "eng", "02T11:40:00"),
      ev("i1", "INCIDENT_CUSTOMER_CONTACT_LOGGED", "cs2", "02T12:10:00"),
      ev("i1", "INCIDENT_CLOSED_BY_CUSTOMER_CONFIRMATION", "cs2", "02T12:30:00"),
    ], ctx);
    const get = (metric: string) => samples.filter((s) => s.metric === metric).map((s) => [s.userId, s.value]);
    expect(get("cs.triage")).toEqual([["cs", 10]]);
    expect(get("noc.dispatch")).toEqual([["noc", 30]]);
    expect(get("eng.ack")).toEqual([["eng", 15]]);
    expect(get("eng.sla")).toEqual([["eng", 1]]); // 180 min from dispatch, target 240
    expect(get("eng.ftf")).toEqual([["eng", 1]]);
    expect(get("sup.team_sla")).toEqual([["sup", 1]]);
    expect(get("cs.confirm")).toEqual([["cs2", 30]]); // only the first contact after the fix
    expect(get("cs.contacts")).toEqual([["cs2", 1], ["cs2", 1]]);
    expect(get("cs.closed")).toEqual([["cs2", 1]]);
  });

  it("a reopening counts against the fix that failed, and the next round is timed afresh", () => {
    const samples = incidentSamples([incident], [
      ev("i1", "INCIDENT_SENT_TO_NOC", "cs", "02T08:10:00"),
      ev("i1", "INCIDENT_NOC_RESOLVED", "noc", "02T09:10:00"),
      ev("i1", "INCIDENT_REOPENED", "cs", "03T09:00:00"),
      ev("i1", "INCIDENT_SENT_TO_NOC", "cs", "03T09:05:00"),
      ev("i1", "INCIDENT_SENT_TO_ENGINEERING", "noc", "03T09:25:00"),
      ev("i1", "INCIDENT_ENGINEER_RESOLVED", "eng", "03T15:25:00"),
    ], ctx);
    expect(samples.filter((s) => s.metric === "noc.ftf").map((s) => s.value)).toEqual([0]);
    expect(samples.filter((s) => s.metric === "eng.ftf").map((s) => s.value)).toEqual([1]);
    expect(samples.filter((s) => s.metric === "eng.sla").map((s) => s.value)).toEqual([0]); // 360 min > 240
    expect(samples.filter((s) => s.metric === "cs.triage").map((s) => s.value)).toEqual([10, 5]);
    expect(samples.filter((s) => s.metric === "noc.dispatch").map((s) => s.value)).toEqual([60, 20]);
  });

  it("counts only steps inside the month, and skips SLA when targets are off", () => {
    const samples = incidentSamples([{ ...incident, createdAt: new Date("2026-10-31T20:00:00Z") }], [
      ev("i1", "INCIDENT_SENT_TO_NOC", "cs", "01T00:00:00"),
      { entityId: "i1", action: "INCIDENT_SENT_TO_ENGINEERING", actorId: "noc", at: new Date("2026-10-31T22:00:00Z") },
      ev("i1", "INCIDENT_ENGINEER_RESOLVED", "eng", "01T02:00:00"),
    ], { ...ctx, slaTargetMinutes: () => null });
    expect(samples.some((s) => s.metric === "noc.dispatch")).toBe(false); // October
    expect(samples.filter((s) => s.metric === "eng.ftf")).toHaveLength(1);
    expect(samples.some((s) => s.metric === "eng.sla")).toBe(false);
  });
});

describe("survey attribution", () => {
  it("credits reviewers with turnaround and surveyors with first-time verification, per round", () => {
    const samples = surveySamples([{ id: "s1", label: "CL-1 · Inspection" }], [
      ev("s1", "SURVEY_SUBMITTED", "eng", "04T09:00:00"),
      ev("s1", "SURVEY_NEEDS_ATTENTION", "rev", "04T13:00:00"),
      ev("s1", "SURVEY_SUBMITTED", "eng", "05T09:00:00"),
      ev("s1", "SURVEY_VERIFIED", "rev2", "05T10:00:00"),
    ], { range, minutes: clock });
    expect(samples.filter((s) => s.metric === "review.time").map((s) => [s.userId, s.value])).toEqual([["rev", 240], ["rev2", 60]]);
    expect(samples.filter((s) => s.metric === "eng.survey_quality").map((s) => s.value)).toEqual([0, 1]);
    expect(samples.filter((s) => s.metric === "eng.surveys")).toHaveLength(2);
  });
});

describe("supervisor teams, year summary and export cells", () => {
  it("credits a fix to the engineer's own supervisor only", () => {
    const samples = incidentSamples([{ id: "i9", severity: "HIGH", createdAt: t("02T08:00:00"), label: "x" }], [
      ev("i9", "INCIDENT_SENT_TO_ENGINEERING", "noc", "02T08:10:00"),
      ev("i9", "INCIDENT_ENGINEER_RESOLVED", "eng-b", "02T09:00:00"),
    ], { range, minutes: clock, slaTargetMinutes: () => 240, supervisorsOf: (id) => (id === "eng-b" ? ["sup-b"] : ["sup-a"]) });
    expect(samples.filter((s) => s.metric === "sup.team_ftf").map((s) => s.userId)).toEqual(["sup-b"]);
  });

  it("summarizes signed months by quarter and year", async () => {
    const { summarizeYear } = await import("@/lib/kpi/history");
    const year = summarizeYear(2026, [
      { period: "2026-01", rating: 4, overallScore: 80, acknowledged: true },
      { period: "2026-02", rating: 3, overallScore: 70, acknowledged: false },
      { period: "2026-05", rating: 5, overallScore: null, acknowledged: true },
    ]);
    expect(year.months).toHaveLength(12);
    expect(year.months[2]).toMatchObject({ period: "2026-03", signed: false, rating: null });
    expect(year.quarters[0]).toEqual({ quarter: 1, signedMonths: 2, averageRating: 3.5, averageScore: 75 });
    expect(year.quarters[1]).toEqual({ quarter: 2, signedMonths: 1, averageRating: 5, averageScore: null });
    expect(year.quarters[2].signedMonths).toBe(0);
    expect(year.total).toEqual({ signedMonths: 3, averageRating: 4, averageScore: 75 });
  });

  it("keeps CSV cells safe from spreadsheet formulas", async () => {
    const { csvCell } = await import("@/lib/kpi/history");
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+1")).toBe("\"'+1\"");
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell("a, b")).toBe("\"a, b\"");
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell(null)).toBe("");
  });
});
