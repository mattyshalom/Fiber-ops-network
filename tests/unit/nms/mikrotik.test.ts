import { describe, expect, it } from "vitest";
import { DEFAULT_THRESHOLDS, evaluateAlarms, type RuleInput, type RuleInterface } from "@/lib/nms/alarm-rules";
import { hottest, isMikrotik, matchOptics, parseGauges, parseOptics } from "@/lib/nms/mikrotik";

/** Rows exactly as in the CCR2004-16G-2S+ walk (RouterOS 7.25.1) sent on 2026-11-17. */
const row = (cells: Record<number, string | number>) => new Map(Object.entries(cells).map(([k, v]) => [Number(k), v]));
const gaugeWalk = new Map([[17, row({ 2: "cpu-temperature", 3: 44, 4: 1 })]]);
const opticalWalk = new Map([
  [18, row({ 2: "sfp-sfpplus2", 3: 1, 4: 0, 5: 131000, 6: 49, 7: 3289, 8: 29, 9: -2850, 10: 0, 11: "OEM", 12: "FNS000030", 14: "SFP+LR-10G-20KM" })],
  [19, row({ 2: "sfp-sfpplus1-OLT", 3: 0, 4: 0, 5: 131000, 6: 39, 7: 3269, 8: 17, 9: -6127, 10: -6038, 11: "HG GENUINE", 12: "2000109702507", 14: "MXPD-243S" })],
]);

describe("MikroTik parsing (real CCR2004 walk)", () => {
  it("recognises RouterOS by its sysObjectID", () => {
    expect(isMikrotik("1.3.6.1.4.1.14988.1")).toBe(true);
    expect(isMikrotik("1.3.6.1.4.1.149880.1")).toBe(false);
    expect(isMikrotik(null)).toBe(false);
  });

  it("reads the health gauge table", () => {
    const sensors = parseGauges(gaugeWalk);
    expect(sensors).toEqual([{ name: "cpu-temperature", value: 44, unit: "C", verified: true }]);
    expect(hottest(sensors)).toMatchObject({ name: "cpu-temperature", value: 44 });
    // Units the walk did not contain are scaled per the MIB but marked unconfirmed, and never used for alarms.
    const more = parseGauges(new Map([[1, row({ 2: "fan1-speed", 3: 5400, 4: 2 })], [2, row({ 2: "psu1-voltage", 3: 120, 4: 3 })], [3, row({ 2: "board-temperature1", 3: 51, 4: 1 })]]));
    expect(more.find((s) => s.name === "psu1-voltage")).toEqual({ name: "psu1-voltage", value: 12, unit: "V", verified: false });
    expect(hottest(more)).toMatchObject({ name: "board-temperature1", value: 51 });
    expect(hottest(more.filter((s) => s.unit !== "C"))).toBeNull();
  });

  it("converts SFP diagnostics, and treats 0 dBm under loss of signal as no reading", () => {
    const [unused, olt] = parseOptics(opticalWalk);
    expect(olt).toEqual({
      index: 19, name: "sfp-sfpplus1-OLT", rxLoss: false, txFault: false, rxDbm: -6.04, txDbm: -6.13,
      temperatureC: 39, voltageV: 3.27, biasMa: 17, wavelengthNm: 1310, vendor: "HG GENUINE", part: "MXPD-243S", serial: "2000109702507",
    });
    expect(unused).toMatchObject({ name: "sfp-sfpplus2", rxLoss: true, rxDbm: null, txDbm: -2.85, part: "SFP+LR-10G-20KM" });
  });

  it("matches optics to ports by name, then by index", () => {
    const ports = [{ ifIndex: 1, name: "ether1" }, { ifIndex: 18, name: "sfp-sfpplus2" }, { ifIndex: 40, name: "sfp-sfpplus1-OLT" }];
    const matched = matchOptics(ports, parseOptics(opticalWalk));
    expect(matched.get(40)?.name).toBe("sfp-sfpplus1-OLT");
    expect(matched.get(18)?.name).toBe("sfp-sfpplus2");
    expect(matched.has(1)).toBe(false);
  });
});

const now = new Date("2026-11-17T12:00:00Z");
const ago = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
const port = (over: Partial<RuleInterface> = {}): RuleInterface => ({
  id: "olt", name: "sfp-sfpplus1-OLT", alias: null, adminStatus: "up", operStatus: "up", previousOperStatus: "up",
  monitored: false, media: "OPTICAL", speedMbps: 1000, inBps: 0, outBps: 0, inErrorsPerMin: 0, outErrorsPerMin: 0,
  optics: { rxLoss: false, rxDbm: -6.04, temperatureC: 39 }, ...over,
});
const input = (over: { device?: Partial<RuleInput["device"]>; interfaces?: RuleInterface[]; openKeys?: string[]; pending?: Record<string, string> } = {}): RuleInput => ({
  device: { name: "TN-CORE-RB", kind: "ROUTER", state: "UP", previousState: "UP", snmpAnswered: true, uptimeSeconds: 1000, previousUptimeSeconds: 940, cpuPct: 3, cpuMaxPct: 5, memoryPct: 10, temperature: { name: "cpu-temperature", value: 44 }, diskPct: 23.5, lastError: null, ...over.device },
  interfaces: over.interfaces ?? [port()],
  openKeys: new Set(over.openKeys ?? []),
  pending: over.pending ?? {},
  now,
  thresholds: DEFAULT_THRESHOLDS,
});
const types = (r: ReturnType<typeof evaluateAlarms>) => r.desired.map((d) => d.type);

describe("health and optics alarms", () => {
  it("raises nothing for the router as walked", () => {
    expect(evaluateAlarms(input()).desired).toEqual([]);
  });

  it("low light alarms on any SFP port after the hold time, and clears with a margin", () => {
    const low = [port({ optics: { rxLoss: false, rxDbm: -19.5, temperatureC: 39 } })];
    expect(types(evaluateAlarms(input({ interfaces: low })))).toEqual([]);
    const held = evaluateAlarms(input({ interfaces: low, pending: { "LOW_LIGHT:olt": ago(10) } }));
    expect(held.desired[0]).toMatchObject({ type: "LOW_LIGHT", interfaceId: "olt", severity: "MINOR", title: "Low light on sfp-sfpplus1-OLT on TN-CORE-RB" });
    expect(held.desired[0].detail).toContain("-19.5 dBm");
    // Open alarm stays at -17.5 (below the -17 clear level) and clears at -16.
    const open = { openKeys: ["LOW_LIGHT:olt"] };
    expect(types(evaluateAlarms(input({ ...open, interfaces: [port({ optics: { rxLoss: false, rxDbm: -17.5, temperatureC: 39 } })] })))).toEqual(["LOW_LIGHT"]);
    expect(types(evaluateAlarms(input({ ...open, interfaces: [port({ optics: { rxLoss: false, rxDbm: -16, temperatureC: 39 } })] })))).toEqual([]);
  });

  it("a port that loses light goes down with the reason, not a low-light alarm", () => {
    const r = evaluateAlarms(input({ interfaces: [port({ operStatus: "down", optics: { rxLoss: true, rxDbm: null, temperatureC: 39 } })], pending: { "LOW_LIGHT:olt": ago(30) } }));
    expect(types(r)).toEqual(["INTERFACE_DOWN"]);
    expect(r.desired[0].detail).toBe("No light received (the SFP reports loss of signal).");
  });

  it("device and SFP temperature, and storage", () => {
    const hot = evaluateAlarms(input({ device: { temperature: { name: "cpu-temperature", value: 88 } }, pending: { HIGH_TEMPERATURE: ago(10) } }));
    expect(hot.desired[0]).toMatchObject({ type: "HIGH_TEMPERATURE", interfaceId: null, severity: "MAJOR", title: "TN-CORE-RB is running hot" });
    expect(evaluateAlarms(input({ device: { temperature: { name: "cpu-temperature", value: 77 } }, pending: { HIGH_TEMPERATURE: ago(10) } })).desired[0].severity).toBe("MINOR");
    const sfp = evaluateAlarms(input({ interfaces: [port({ optics: { rxLoss: false, rxDbm: -6, temperatureC: 72 } })], pending: { "HIGH_TEMPERATURE:olt": ago(10) } }));
    expect(sfp.desired[0]).toMatchObject({ type: "HIGH_TEMPERATURE", interfaceId: "olt", title: "SFP on sfp-sfpplus1-OLT on TN-CORE-RB is hot" });
    const disk = evaluateAlarms(input({ device: { diskPct: 93 }, pending: { LOW_DISK: ago(10) } }));
    expect(disk.desired[0]).toMatchObject({ type: "LOW_DISK", severity: "WARNING", title: "Storage nearly full on TN-CORE-RB" });
  });

  it("devices without optics or sensors are unaffected", () => {
    expect(evaluateAlarms(input({ device: { temperature: null, diskPct: null }, interfaces: [port({ optics: null })] })).desired).toEqual([]);
  });
});
