import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as getDevice } from "@/app/api/nms/devices/[id]/route";
import { GET as samples } from "@/app/api/nms/devices/[id]/samples/route";
import { POST as testConnection } from "@/app/api/nms/devices/test/route";
import { encryptCredentials } from "@/lib/nms/credentials";
import { closeLiveHub } from "@/lib/nms/live";
import { afterPolls, defaultPollDeps, pollDevice, type PollDeps } from "@/lib/nms/poller";
import { readDevice } from "@/lib/nms/snmp";
import { startSimulatedDevice, type SimulatedDevice } from "@/lib/nms/simulator";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * MikroTik health and SFP optics end to end: a simulated CCR2004 answering
 * with the values of the real walk (docs/p7-nms.md §14) is polled through
 * SNMP; readings, graphs and alarms follow.
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let sim: SimulatedDevice;
let deviceId = "";
const COMMUNITY = "mtk-test-ro";
const PORT = 18_000 + Math.floor(Math.random() * 800);
const deps: PollDeps = { ...defaultPollDeps, ping: async () => ({ ok: false, rttMs: null }), readDevice: (t) => readDevice({ ...t, timeoutMs: 600, retries: 0 }) };
const poll = async () => { const outcome = await pollDevice(deviceId, deps); await afterPolls([outcome]); return outcome; };
const open = () => prisma.nmsAlarm.findMany({ where: { deviceId, state: { not: "CLEARED" } }, select: { type: true, title: true, detail: true, interface: { select: { name: true } } }, orderBy: { type: "asc" } });

beforeAll(async () => {
  a = await createOrg("MikroTik");
  sim = await startSimulatedDevice({
    port: PORT, community: COMMUNITY, sysName: "TN-CORE-RB", sysDescr: "RouterOS CCR2004-16G-2S+ 7.25.1",
    interfaces: [
      { name: "ether1", speedMbps: 1000 },
      { name: "sfp-sfpplus2", speedMbps: 10_000, up: false, ifType: 6 },
      { name: "sfp-sfpplus1-OLT", speedMbps: 1000, ifType: 6 },
    ],
    cpuLoads: [2, 5, 2, 4],
    memory: { sizeKb: 4_194_304, usedKb: 425_328 },
    mikrotik: {
      sensors: [{ name: "cpu-temperature", value: 44, unit: 1 }],
      optics: [
        { ifIndex: 2, rxLoss: true, wavelength: 131000, temperatureC: 49, voltageMv: 3289, biasMa: 29, txPower: -2850, rxPower: 0, vendor: "OEM", serial: "FNS000030", part: "SFP+LR-10G-20KM" },
        { ifIndex: 3, wavelength: 131000, temperatureC: 39, voltageMv: 3269, biasMa: 17, txPower: -6127, rxPower: -6038, vendor: "HG GENUINE", serial: "2000109702507", part: "MXPD-243S" },
      ],
    },
  });
  await prisma.organization.update({ where: { id: a.id }, data: { settings: { nms: { allowedNetworks: ["127.0.0.0/8"], thresholds: { holdSeconds: 0 } } } } });
  const device = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "TN-CORE-RB", kind: "ROUTER", managementIp: "127.0.0.1", snmpPort: PORT, pingEnabled: false, snmpVersion: "V2C", snmpCredentials: encryptCredentials({ version: "V2C", community: COMMUNITY }) } });
  deviceId = device.id;
});

afterAll(async () => {
  await sim.stop();
  await closeLiveHub();
});

describe("MikroTik health and optics", () => {
  it("reads temperature, storage and SFP diagnostics as the real router reports them", async () => {
    const outcome = await poll();
    expect(outcome.state).toBe("UP");
    await signInAs(a.users.NOC_ENGINEER);
    const detail = await readJson<{ cpuPct: number; cpuMaxPct: number; memoryPct: number; diskPct: number; sensors: unknown; interfaces: Array<{ name: string; optics: Record<string, unknown> | null }> }>(await getDevice(request(`/api/nms/devices/${deviceId}`), params({ id: deviceId })));
    expect(detail.body).toMatchObject({ cpuPct: 3.3, cpuMaxPct: 5, memoryPct: 10.1, diskPct: 75 });
    expect(detail.body.sensors).toEqual([{ name: "cpu-temperature", value: 44, unit: "C", verified: true }]);
    const byName = Object.fromEntries(detail.body.interfaces.map((i) => [i.name, i.optics]));
    expect(byName.ether1).toBeNull();
    expect(byName["sfp-sfpplus1-OLT"]).toMatchObject({ rxLoss: false, rxDbm: -6.04, txDbm: -6.13, temperatureC: 39, wavelengthNm: 1310, vendor: "HG GENUINE", part: "MXPD-243S" });
    expect(byName["sfp-sfpplus2"]).toMatchObject({ rxLoss: true, rxDbm: null });
    expect(await open()).toEqual([]);
  });

  it("keeps light levels and temperature for graphs", async () => {
    await poll();
    const olt = await prisma.nmsInterface.findFirstOrThrow({ where: { deviceId, name: "sfp-sfpplus1-OLT" } });
    await signInAs(a.users.NOC_ENGINEER);
    const rx = await readJson<{ stats: { last: number } | null; points: unknown[] }>(await samples(request(`/api/nms/devices/${deviceId}/samples?metric=rxDbm&interfaceId=${olt.id}&hours=1`), params({ id: deviceId })));
    expect(rx.body.stats?.last).toBe(-6.04);
    const temp = await readJson<{ stats: { last: number } | null }>(await samples(request(`/api/nms/devices/${deviceId}/samples?metric=temperatureC&hours=1`), params({ id: deviceId })));
    expect(temp.body.stats?.last).toBe(44);
    expect((await samples(request(`/api/nms/devices/${deviceId}/samples?metric=rxDbm&hours=1`), params({ id: deviceId })))!.status).toBe(400);
  });

  it("alarms on low light, then on loss of light with the reason, and clears on recovery", async () => {
    sim.setOptics(3, { rxPower: -21500 });
    await poll();
    expect(await open()).toEqual([expect.objectContaining({ type: "LOW_LIGHT", title: "Low light on sfp-sfpplus1-OLT on TN-CORE-RB" })]);

    // The fibre is cut: no light, the port goes down.
    sim.setOptics(3, { rxLoss: true });
    sim.setInterfaceUp(3, false);
    await poll();
    const cut = await open();
    expect(cut.map((x) => x.type)).toEqual(["INTERFACE_DOWN"]);
    expect(cut[0].detail).toContain("No light received");

    sim.setOptics(3, { rxLoss: false, rxPower: -6038 });
    sim.setInterfaceUp(3, true);
    await poll();
    expect(await open()).toEqual([]);
  });

  it("alarms when the router or an SFP runs hot", async () => {
    sim.setSensor("cpu-temperature", 82);
    sim.setOptics(3, { temperatureC: 74 });
    await poll();
    const hot = await open();
    expect(hot.map((x) => `${x.type}:${x.interface?.name ?? "device"}`).sort()).toEqual(["HIGH_TEMPERATURE:device", "HIGH_TEMPERATURE:sfp-sfpplus1-OLT"]);
    sim.setSensor("cpu-temperature", 44);
    sim.setOptics(3, { temperatureC: 39 });
    await poll();
    expect(await open()).toEqual([]);
  });
});

describe("test connection", () => {
  type Result = { allowed: boolean; ping: { ok: boolean }; snmp: { ok: boolean; failure: string | null }; identity: { vendor: string; model: string; version: string } | null; found: { optics: number; sensors: number; interfaces: number } | null; advice: Array<{ level: string; text: string }> };
  const run = async (body: Record<string, unknown>) => readJson<Result & { error?: string }>(await testConnection(request("/api/nms/devices/test", { body })));

  it("reads the device without saving it, and recognises the CCR2004", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const before = await prisma.nmsDevice.count({ where: { organizationId: a.id } });
    const ok = await run({ managementIp: "127.0.0.1", snmpPort: PORT, pingEnabled: true, snmp: { version: "V2C", community: COMMUNITY } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ allowed: true, ping: { ok: true }, snmp: { ok: true }, identity: { vendor: "MikroTik", model: "CCR2004-16G-2S+", version: "7.25.1" }, found: { interfaces: 3, sensors: 1, optics: 2 } });
    expect(ok.body.advice.every((x) => x.level === "ok")).toBe(true);
    expect(await prisma.nmsDevice.count({ where: { organizationId: a.id } })).toBe(before);
  });

  it("explains a wrong community, uses stored credentials, and never contacts other networks", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const wrong = await run({ managementIp: "127.0.0.1", snmpPort: PORT, pingEnabled: false, snmp: { version: "V2C", community: "not-the-community" } });
    expect(wrong.body.snmp).toMatchObject({ ok: false, failure: "TIMEOUT" });
    expect(wrong.body.advice.find((x) => x.level === "error")?.text).toContain("wrong community");
    const stored = await run({ managementIp: "127.0.0.1", snmpPort: PORT, pingEnabled: false, deviceId });
    expect(stored.body.snmp.ok).toBe(true);
    const outside = await run({ managementIp: "10.99.1.1", pingEnabled: true, snmp: { version: "V2C", community: COMMUNITY } });
    expect(outside.body).toMatchObject({ allowed: false, snmp: { ok: false } });
    expect((await run({ managementIp: "not-an-ip", pingEnabled: true })).status).toBe(400);
  }, 30_000);

  it("is for administrators", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await run({ managementIp: "127.0.0.1", pingEnabled: true })).status).toBe(403);
  });
});
