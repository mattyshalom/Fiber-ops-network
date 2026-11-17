import { describe, expect, it } from "vitest";
import { merge, outageIntervals, overall, subtract, summarize, windowsFor } from "@/lib/nms/availability";
import { rollupSource } from "@/lib/nms/rollups";

const H = 3_600_000;
const M = 60_000;
const day0 = Date.UTC(2026, 10, 1);
const at = (h: number, m = 0) => new Date(day0 + h * H + m * M);

describe("outage intervals from an alarm timeline", () => {
  it("opens, clears and reopens (flapping counts each time)", () => {
    const events = [{ kind: "OPENED", at: at(2) }, { kind: "ACKNOWLEDGED", at: at(2, 5) }, { kind: "CLEARED", at: at(2, 30) }, { kind: "REOPENED", at: at(3) }, { kind: "CLEARED", at: at(3, 10) }];
    expect(outageIntervals(events, day0, day0 + 24 * H)).toEqual([[at(2).getTime(), at(2, 30).getTime()], [at(3).getTime(), at(3, 10).getTime()]]);
  });
  it("clips to the period and keeps an outage still open at the end", () => {
    const events = [{ kind: "OPENED", at: new Date(day0 - H) }, { kind: "CLEARED", at: at(1) }, { kind: "REOPENED", at: at(23) }];
    expect(outageIntervals(events, day0, day0 + 24 * H)).toEqual([[day0, at(1).getTime()], [at(23).getTime(), day0 + 24 * H]]);
  });
  it("merges and subtracts intervals", () => {
    expect(merge([[5, 10], [1, 3], [2, 6]])).toEqual([[1, 10]]);
    expect(subtract([[0, 100]], [[10, 20], [15, 30], [90, 120]])).toEqual([[0, 10], [30, 90]]);
    expect(subtract([[0, 10]], [])).toEqual([[0, 10]]);
  });
});

describe("availability summary", () => {
  it("counts maintenance as planned and the rest as unplanned", () => {
    // 30 days; down 1 h, of which 20 min inside a maintenance window; another 30 min outage.
    const to = day0 + 30 * 24 * H;
    const s = summarize({ from: day0, to, outages: [[at(10).getTime(), at(11).getTime()], [at(50).getTime(), at(50, 30).getTime()]], maintenance: [[at(9, 30).getTime(), at(10, 20).getTime()]] });
    expect(s.downMs).toBe(90 * M);
    expect(s.plannedMs).toBe(20 * M);
    expect(s.unplannedMs).toBe(70 * M);
    expect(s.outages).toBe(2);
    expect(s.longestMs).toBe(40 * M);
    expect(s.mttrMs).toBe(35 * M);
    expect(s.availabilityPct).toBe(99.8380); // 1 - 70 min / 43,200 min
    expect(s.availabilityAllPct).toBe(99.7917);
  });
  it("an outage entirely inside maintenance is not an outage", () => {
    const s = summarize({ from: day0, to: day0 + 24 * H, outages: [[at(2).getTime(), at(3).getTime()]], maintenance: [[at(1).getTime(), at(4).getTime()]] });
    expect(s).toMatchObject({ outages: 0, unplannedMs: 0, availabilityPct: 100, mttrMs: null });
    expect(s.availabilityAllPct).toBeCloseTo(95.8333, 3);
  });
  it("overlapping alarms are not counted twice; the network figure is weighted by monitored time", () => {
    const a = summarize({ from: 0, to: 100 * H, outages: [[0, H], [30 * M, 2 * H]], maintenance: [] });
    expect(a.unplannedMs).toBe(2 * H);
    expect(a.outages).toBe(1);
    const b = summarize({ from: 50 * H, to: 100 * H, outages: [], maintenance: [] });
    expect(overall([a, b])).toEqual({ availabilityPct: 98.6667, unplannedMs: 2 * H, outages: 1 });
  });
});

describe("maintenance coverage", () => {
  const w = (over: Partial<{ deviceId: string | null; includeDownstream: boolean; siteAssetId: string | null }>) => ({ deviceId: null, includeDownstream: true, siteAssetId: null, startsAt: at(1), endsAt: at(2), ...over });
  const parents = new Map<string, string | null>([["core", null], ["agg", "core"], ["olt", "agg"]]);
  it("covers the device, everything downstream of an upstream window, and its site", () => {
    expect(windowsFor({ id: "olt", siteAssetId: null }, parents, [w({ deviceId: "core" })])).toHaveLength(1);
    expect(windowsFor({ id: "olt", siteAssetId: null }, parents, [w({ deviceId: "core", includeDownstream: false })])).toHaveLength(0);
    expect(windowsFor({ id: "core", siteAssetId: null }, parents, [w({ deviceId: "olt" })])).toHaveLength(0);
    expect(windowsFor({ id: "agg", siteAssetId: "pop-1" }, parents, [w({ siteAssetId: "pop-1" }), w({ siteAssetId: "pop-2" })])).toHaveLength(1);
  });
  it("survives a loop in the device chain", () => {
    const loop = new Map<string, string | null>([["a", "b"], ["b", "a"]]);
    expect(windowsFor({ id: "a", siteAssetId: null }, loop, [w({ deviceId: "b" })])).toHaveLength(1);
  });
});

describe("graph source by range", () => {
  it("uses raw readings up to 48 h, hourly up to 90 days, then daily", () => {
    expect(rollupSource(48)).toBe("RAW");
    expect(rollupSource(168)).toBe("HOUR");
    expect(rollupSource(90 * 24)).toBe("HOUR");
    expect(rollupSource(365 * 24)).toBe("DAY");
  });
});
