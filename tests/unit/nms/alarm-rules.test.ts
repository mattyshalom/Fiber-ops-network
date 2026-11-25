import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS, evaluateAlarms, resolveThresholds, type RuleInput, type RuleInterface } from "@/lib/nms/alarm-rules";

const now = new Date("2026-11-16T12:00:00Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();

const port = (over: Partial<RuleInterface> = {}): RuleInterface => ({
  id: "if1", name: "sfp-sfpplus1", alias: "Uplink", adminStatus: "up", operStatus: "up", previousOperStatus: "up",
  monitored: true, media: "OPTICAL", speedMbps: 10_000, inBps: 1e9, outBps: 2e8, inErrorsPerMin: 0, outErrorsPerMin: 0, ...over,
});

const input = (over: { device?: Partial<RuleInput["device"]>; interfaces?: RuleInterface[]; openKeys?: string[]; pending?: Record<string, string>; thresholds?: Partial<typeof DEFAULT_THRESHOLDS> } = {}): RuleInput => ({
  device: {
    name: "core-1", kind: "ROUTER", state: "UP", previousState: "UP", snmpAnswered: true, uptimeSeconds: 5000, previousUptimeSeconds: 4940,
    cpuPct: 20, cpuMaxPct: 30, memoryPct: 40, lastError: null, ...over.device,
  },
  interfaces: over.interfaces ?? [port()],
  openKeys: new Set(over.openKeys ?? []),
  pending: over.pending ?? {},
  now,
  thresholds: { ...DEFAULT_THRESHOLDS, ...over.thresholds },
});
const types = (r: ReturnType<typeof evaluateAlarms>) => r.desired.map((d) => d.type);

describe("device alarms", () => {
  it("raises nothing for a healthy device", () => {
    const r = evaluateAlarms(input());
    expect(r.desired).toEqual([]);
    expect(r.rebooted).toBe(false);
  });

  it("rates a down router or OLT critical and a down switch major", () => {
    const router = evaluateAlarms(input({ device: { state: "DOWN", snmpAnswered: false, lastError: "No reply to ping or SNMP." } }));
    expect(router.desired).toEqual([{ key: "DEVICE_DOWN", type: "DEVICE_DOWN", interfaceId: null, severity: "CRITICAL", title: "core-1 is down", detail: "No reply to ping or SNMP." }]);
    expect(evaluateAlarms(input({ device: { kind: "OLT", state: "DOWN", snmpAnswered: false } })).desired[0].severity).toBe("CRITICAL");
    expect(evaluateAlarms(input({ device: { kind: "SWITCH", state: "DOWN", snmpAnswered: false } })).desired[0].severity).toBe("MAJOR");
  });

  it("does not judge ports, CPU or memory when SNMP did not answer, and keeps their timers", () => {
    const r = evaluateAlarms(input({ device: { state: "DOWN", snmpAnswered: false }, openKeys: ["INTERFACE_DOWN:if1", "HIGH_CPU"], pending: { HIGH_CPU: minutesAgo(30) } }));
    expect([...r.evaluated].sort()).toEqual(["DEVICE_DEGRADED", "DEVICE_DOWN"]);
    expect(r.pending).toEqual({ HIGH_CPU: minutesAgo(30) });
  });

  it("raises a degraded alarm when only SNMP fails", () => {
    expect(evaluateAlarms(input({ device: { state: "DEGRADED", snmpAnswered: false, lastError: "Answers ping but not SNMP." } })).desired[0]).toMatchObject({ type: "DEVICE_DEGRADED", severity: "MINOR" });
  });

  it("notices a reboot from uptime going backwards", () => {
    expect(evaluateAlarms(input({ device: { uptimeSeconds: 120, previousUptimeSeconds: 864_000 } })).rebooted).toBe(true);
    expect(evaluateAlarms(input({ device: { uptimeSeconds: 120, previousUptimeSeconds: null } })).rebooted).toBe(false);
  });
});

describe("port alarms", () => {
  it("raises port down only for an enabled physical port that was up", () => {
    expect(evaluateAlarms(input({ interfaces: [port({ operStatus: "down" })] })).desired[0]).toMatchObject({ type: "INTERFACE_DOWN", interfaceId: "if1", severity: "MAJOR", title: "sfp-sfpplus1 on core-1 is down" });
    expect(evaluateAlarms(input({ interfaces: [port({ operStatus: "down", monitored: false })] })).desired[0].severity).toBe("MINOR");
    // Never up (unused port), disabled on purpose, virtual, or gone: no alarm.
    expect(types(evaluateAlarms(input({ interfaces: [port({ operStatus: "down", previousOperStatus: "down" })] })))).toEqual([]);
    expect(types(evaluateAlarms(input({ interfaces: [port({ operStatus: "down", previousOperStatus: null })] })))).toEqual([]);
    expect(types(evaluateAlarms(input({ interfaces: [port({ operStatus: "down", adminStatus: "down" })] })))).toEqual([]);
    expect(types(evaluateAlarms(input({ interfaces: [port({ operStatus: "down", media: "VIRTUAL" })] })))).toEqual([]);
  });

  it("keeps a port-down alarm open while the port stays down", () => {
    expect(types(evaluateAlarms(input({ interfaces: [port({ operStatus: "down", previousOperStatus: "down" })], openKeys: ["INTERFACE_DOWN:if1"] })))).toEqual(["INTERFACE_DOWN"]);
  });

  it("raises high utilisation only after it has lasted the hold time, and clears with hysteresis", () => {
    const busy = port({ inBps: 9e9 }); // 90 % of 10 Gb/s
    const first = evaluateAlarms(input({ interfaces: [busy] }));
    expect(types(first)).toEqual([]);
    expect(first.pending).toEqual({ "HIGH_UTILIZATION:if1": now.toISOString() });
    const later = evaluateAlarms(input({ interfaces: [busy], pending: { "HIGH_UTILIZATION:if1": minutesAgo(11) } }));
    expect(later.desired[0]).toMatchObject({ type: "HIGH_UTILIZATION", severity: "WARNING", title: "sfp-sfpplus1 on core-1 is 90 % full", detail: "sfp-sfpplus1 (Uplink): in at 90 % of 10 Gb/s" });
    // 82 %: below the alarm level but above the clear level → stays open.
    expect(types(evaluateAlarms(input({ interfaces: [port({ inBps: 8.2e9 })], openKeys: ["HIGH_UTILIZATION:if1"] })))).toEqual(["HIGH_UTILIZATION"]);
    // 70 %: clears, and the timer resets.
    const cleared = evaluateAlarms(input({ interfaces: [port({ inBps: 7e9 })], openKeys: ["HIGH_UTILIZATION:if1"], pending: { "HIGH_UTILIZATION:if1": minutesAgo(30) } }));
    expect(types(cleared)).toEqual([]);
    expect(cleared.pending).toEqual({});
  });

  it("watches traffic and errors only on ports that keep history", () => {
    const r = evaluateAlarms(input({ interfaces: [port({ monitored: false, inBps: 9.9e9, inErrorsPerMin: 500 })], pending: { "HIGH_UTILIZATION:if1": minutesAgo(60), "INTERFACE_ERRORS:if1": minutesAgo(60) } }));
    expect(types(r)).toEqual([]);
    expect(types(evaluateAlarms(input({ interfaces: [port({ inErrorsPerMin: 30 })], pending: { "INTERFACE_ERRORS:if1": minutesAgo(11) } })))).toEqual(["INTERFACE_ERRORS"]);
  });
});

describe("CPU and memory", () => {
  it("alarms on a busy average or on one overloaded processor", () => {
    const held = { HIGH_CPU: minutesAgo(11) };
    expect(evaluateAlarms(input({ device: { cpuPct: 88, cpuMaxPct: 92 }, pending: held })).desired[0]).toMatchObject({ type: "HIGH_CPU", severity: "WARNING", detail: "CPU average 88 %" });
    // A 16-core router: average 30 %, one core pinned at 99 %.
    expect(evaluateAlarms(input({ device: { cpuPct: 30, cpuMaxPct: 99 }, pending: held })).desired[0]).toMatchObject({ type: "HIGH_CPU", detail: "CPU busiest processor 99 % (average 30 %)" });
    expect(evaluateAlarms(input({ device: { cpuPct: 97, cpuMaxPct: 100 }, pending: held })).desired[0].severity).toBe("MAJOR");
    expect(types(evaluateAlarms(input({ device: { cpuPct: 60, cpuMaxPct: 80 }, pending: held })))).toEqual([]);
  });

  it("alarms on memory after the hold time", () => {
    expect(types(evaluateAlarms(input({ device: { memoryPct: 93 } })))).toEqual([]);
    expect(evaluateAlarms(input({ device: { memoryPct: 93 }, pending: { HIGH_MEMORY: minutesAgo(10) } })).desired[0]).toMatchObject({ type: "HIGH_MEMORY", detail: "Memory 93 % in use" });
  });

  it("can alarm at once when the hold time is set to zero", () => {
    expect(types(evaluateAlarms(input({ device: { memoryPct: 95 }, thresholds: { holdSeconds: 0 } })))).toEqual(["HIGH_MEMORY"]);
  });
});

describe("thresholds", () => {
  it("fills in defaults and ignores invalid overrides", () => {
    expect(resolveThresholds({ utilizationPct: 70 })).toEqual({ ...DEFAULT_THRESHOLDS, utilizationPct: 70 });
    expect(resolveThresholds({ utilizationPct: 170 })).toEqual(DEFAULT_THRESHOLDS);
    expect(resolveThresholds(null)).toEqual(DEFAULT_THRESHOLDS);
  });
});

describe("packet loss and latency (docs/p12-noc.md N1)", () => {
  const ping = (lossPct: number, rttMs: number | null = 5, received = 4 - Math.round(lossPct / 25)) => ({ received, lossPct, rttMs });
  it("alarm after the hold time, only while some echoes come back", () => {
    const first = evaluateAlarms(input({ device: { ping: ping(25) } }));
    expect(types(first)).not.toContain("PACKET_LOSS");
    expect(first.pending.PACKET_LOSS).toBe(now.toISOString());
    const held = evaluateAlarms(input({ device: { ping: ping(25) }, pending: { PACKET_LOSS: minutesAgo(11) } }));
    expect(held.desired.find((d) => d.type === "PACKET_LOSS")).toMatchObject({ severity: "MINOR", title: "Packet loss to core-1" });
    expect(types(evaluateAlarms(input({ device: { ping: ping(75) }, pending: { PACKET_LOSS: minutesAgo(11) } })))).toContain("PACKET_LOSS");
    // Nothing came back: that is "down", not loss; timers are kept, nothing new alarms.
    const silent = evaluateAlarms(input({ device: { ping: ping(100, null, 0) }, pending: { PACKET_LOSS: minutesAgo(11) } }));
    expect(types(silent)).not.toContain("PACKET_LOSS");
    expect(silent.evaluated.has("PACKET_LOSS")).toBe(false);
    expect(silent.pending.PACKET_LOSS).toBe(minutesAgo(11));
  });

  it("clears below the clear level, and latency alarms on the average round trip", () => {
    expect(types(evaluateAlarms(input({ device: { ping: ping(0) }, openKeys: ["PACKET_LOSS"] })))).not.toContain("PACKET_LOSS");
    expect(types(evaluateAlarms(input({ device: { ping: ping(5) }, openKeys: ["PACKET_LOSS"] })))).toContain("PACKET_LOSS"); // above 2 % clear level
    expect(types(evaluateAlarms(input({ device: { ping: ping(0, 220) }, pending: { HIGH_LATENCY: minutesAgo(11) } })))).toContain("HIGH_LATENCY");
    expect(types(evaluateAlarms(input({ device: { ping: ping(0, 90) }, openKeys: ["HIGH_LATENCY"] })))).not.toContain("HIGH_LATENCY");
  });
});
