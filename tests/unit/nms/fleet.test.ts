import { describe, expect, it } from "vitest";
import { cellLevels, DEFAULT_FLEET_LIMITS, needsAttention, performanceIssue, type FleetDevice } from "@/app/nms-fleet";

/** Fleet health colours and filters (docs/p12-noc.md N2). */
const device = (over: Partial<FleetDevice> = {}): FleetDevice => ({
  id: "d1", name: "core-1", kind: "ROUTER", vendor: "MikroTik", model: null, managementIp: "10.0.0.1", state: "UP", stateSince: "2026-11-25T00:00:00Z",
  pingEnabled: true, lastPolledAt: "2026-11-25T10:00:00Z", lastRttMs: 4, lastLossPct: 0, lastJitterMs: 1, uptimeSeconds: 86_400,
  cpuPct: 20, memoryPct: 40, sensors: [{ name: "cpu", value: 50, unit: "C", verified: true }], siteAsset: null, interfaces: { up: 4, total: 6 }, stale: false, ...over,
});
const t = DEFAULT_FLEET_LIMITS;

describe("fleet health", () => {
  it("colours each figure against the limits; missing figures are 'na', not zero", () => {
    expect(cellLevels(device(), t)).toEqual({ latency: "ok", loss: "ok", jitter: "ok", cpu: "ok", memory: "ok", temperature: "ok" });
    expect(cellLevels(device({ lastRttMs: 120, lastLossPct: 5, lastJitterMs: 40, cpuPct: 90, memoryPct: 85, sensors: [{ name: "cpu", value: 80, unit: "C", verified: true }] }), t))
      .toEqual({ latency: "warn", loss: "warn", jitter: "warn", cpu: "bad", memory: "warn", temperature: "bad" });
    expect(cellLevels(device({ lastRttMs: null, lastLossPct: null, lastJitterMs: null, cpuPct: null, memoryPct: null, sensors: null }), t))
      .toEqual({ latency: "na", loss: "na", jitter: "na", cpu: "na", memory: "na", temperature: "na" });
    // A device that does not answer: its last CPU figure is not shown as current.
    expect(cellLevels(device({ state: "DOWN", cpuPct: 95 }), t).cpu).toBe("na");
  });

  it("needs attention: not up, stale, alarming or over a limit; paused devices never", () => {
    expect(needsAttention(device(), t)).toBe(false);
    expect(needsAttention(device({ state: "DOWN" }), t)).toBe(true);
    expect(needsAttention(device({ stale: true }), t)).toBe(true);
    expect(needsAttention(device(), t, 1)).toBe(true);
    expect(needsAttention(device({ lastLossPct: 20 }), t)).toBe(true);
    expect(needsAttention(device({ state: "PAUSED" }), t)).toBe(false);
  });

  it("performance issues are answering devices over a limit, not down or stale ones", () => {
    expect(performanceIssue(device({ lastRttMs: 200 }), t)).toBe(true);
    expect(performanceIssue(device({ state: "DOWN", lastRttMs: 200 }), t)).toBe(false);
    expect(performanceIssue(device({ stale: true, cpuPct: 99 }), t)).toBe(false);
    expect(performanceIssue(device({ lastLossPct: 5 }), t)).toBe(false); // some loss is a warning, not over the limit
  });
});
