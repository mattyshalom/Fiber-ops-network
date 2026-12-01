import { describe, expect, it } from "vitest";
import { alarmable, desiredAlarms, HOLD_MS, settle } from "@/lib/ipam/alarms";
import type { Problem } from "@/lib/ipam/service";

const problems: Problem[] = [
  { kind: "DHCP_ON_FIXED", severity: "error", key: "DHCP_ON_FIXED:10.0.0.5", deviceIds: ["r1"], message: "10.0.0.5 is fixed for A, but DHCP gave it to B." },
  { kind: "TWO_MACS", severity: "error", key: "TWO_MACS:10.0.0.6", deviceIds: ["r1", "r2"], message: "10.0.0.6 answered from 2 MACs." },
  { kind: "TWO_CUSTOMERS", severity: "error", key: "TWO_CUSTOMERS:10.0.0.7", deviceIds: [], message: "two subscriptions" },
  { kind: "ROUTER_POOL_NEARLY_FULL", severity: "warning", key: "POOL:r1:lan", deviceIds: ["r1"], message: "lan 92 %" },
  { kind: "ROUTER_POOL_NEARLY_FULL", severity: "error", key: "POOL:r2:ppp", deviceIds: ["r2"], message: "ppp 100 %" },
  { kind: "STATIC_IN_POOL", severity: "warning", key: undefined, message: "warning only" },
];

describe("IP alarms", () => {
  it("only conflicts and router pools that involve a device raise alarms", () => {
    expect(alarmable(problems).map((a) => [a.key, a.type, a.full])).toEqual([
      ["DHCP_ON_FIXED:10.0.0.5", "IP_CONFLICT", false], ["TWO_MACS:10.0.0.6", "IP_CONFLICT", false], ["POOL:r1:lan", "IP_POOL_FULL", false], ["POOL:r2:ppp", "IP_POOL_FULL", true],
    ]);
  });

  it("a problem must last 30 minutes; one that goes away starts again", () => {
    const t0 = new Date("2026-12-01T10:00:00Z");
    const items = alarmable(problems);
    const first = settle({}, items, t0);
    expect(first.ready).toEqual([]);
    const later = settle(first.since, items.slice(0, 2), new Date(t0.getTime() + HOLD_MS));
    expect(later.ready.map((a) => a.key)).toEqual(["DHCP_ON_FIXED:10.0.0.5", "TWO_MACS:10.0.0.6"]);
    expect(Object.keys(later.since)).toEqual(["DHCP_ON_FIXED:10.0.0.5", "TWO_MACS:10.0.0.6"]); // the pools were forgotten
    expect(settle(later.since, items, new Date(t0.getTime() + HOLD_MS + 60_000)).ready.map((a) => a.key)).not.toContain("POOL:r1:lan");
  });

  it("one alarm per router and type, naming everything wrong; full pools are major", () => {
    const names = new Map([["r1", "CORE"], ["r2", "EDGE"]]);
    const out = desiredAlarms(alarmable(problems), names);
    expect(out.map((a) => [a.deviceId, a.type, a.severity, a.title])).toEqual([
      ["r1", "IP_CONFLICT", "MAJOR", "CORE: 2 IP address conflicts"],
      ["r2", "IP_CONFLICT", "MAJOR", "EDGE: 1 IP address conflict"],
      ["r1", "IP_POOL_FULL", "WARNING", "CORE: 1 address pool nearly full"],
      ["r2", "IP_POOL_FULL", "MAJOR", "EDGE: 1 address pool full"],
    ]);
    expect(out[0].detail).toBe("10.0.0.5 is fixed for A, but DHCP gave it to B.\n10.0.0.6 answered from 2 MACs.");
    expect(desiredAlarms(alarmable(problems), new Map([["r1", "CORE"]])).every((a) => a.deviceId === "r1")).toBe(true);
  });
});
