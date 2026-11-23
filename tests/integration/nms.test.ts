import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as listDevices, POST as createDevice } from "@/app/api/nms/devices/route";
import { DELETE as deleteDevice, GET as getDevice, PATCH as patchDevice } from "@/app/api/nms/devices/[id]/route";
import { POST as pollNow } from "@/app/api/nms/devices/[id]/poll/route";
import { GET as samples } from "@/app/api/nms/devices/[id]/samples/route";
import { GET as states } from "@/app/api/nms/states/route";
import { POST as importDevices } from "@/app/api/nms/devices/import/route";
import { PATCH as patchInterface } from "@/app/api/nms/interfaces/[id]/route";
import { GET as getSettings, PUT as putSettings } from "@/app/api/nms/settings/route";
import { defaultPollDeps, pollDevice, runPollCycle, type PollDeps } from "@/lib/nms/poller";
import { readDevice } from "@/lib/nms/snmp";
import { startSimulatedDevice, type SimulatedDevice } from "@/lib/nms/simulator";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * P7 N1: device management API and the poller against a simulated SNMP
 * device on 127.0.0.1 (lib/nms/simulator.ts).
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
let sim: SimulatedDevice;
const SIM_PORT = 16_400 + Math.floor(Math.random() * 500);
const COMMUNITY = "it-community-ro";

// Short SNMP timeouts so failure cases finish quickly; ping is controlled by each test.
let pingReply = false;
const deps: PollDeps = {
  ...defaultPollDeps,
  ping: async () => ({ ok: pingReply, rttMs: pingReply ? 1.5 : null }),
  readDevice: (target) => readDevice({ ...target, timeoutMs: 400, retries: 0 }),
};

const json = <T = Record<string, unknown>>(response: Response | undefined | null) => readJson<T>(response);
const deviceBody = (overrides: Record<string, unknown> = {}) => ({
  name: "core-1", kind: "ROUTER", managementIp: "127.0.0.1", pingEnabled: false,
  snmp: { version: "V2C", community: COMMUNITY }, snmpPort: SIM_PORT, ...overrides,
});
const ids = {} as Record<string, string>;

beforeAll(async () => {
  a = await createOrg("NMS A");
  b = await createOrg("NMS B");
  sim = await startSimulatedDevice({
    port: SIM_PORT, community: COMMUNITY, sysName: "sim-core-1", interfaces: [
      { name: "xe-0/0/0", alias: "Uplink", speedMbps: 10_000, inBps: 800_000_000, outBps: 200_000_000 },
      { name: "ge-0/0/1", speedMbps: 1000, inBps: 1_000_000, outBps: 1_000_000 },
      { name: "ge-0/0/2", speedMbps: 1000, up: false },
    ],
    cpuLoads: [10, 30, 20, 40],
    memory: { sizeKb: 4_000_000, usedKb: 1_000_000 },
  });
});

afterAll(async () => { await sim?.stop(); });

describe("allowed management networks", () => {
  it("refuses devices until a network is allowed, and only admins change the list", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const refused = await json<{ error: string }>(await createDevice(request("/api/nms/devices", { body: deviceBody() })));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/No management networks are allowed yet/);

    await signInAs(a.users.NOC_ENGINEER);
    expect((await putSettings(request("/api/nms/settings", { method: "PUT", body: { allowedNetworks: ["127.0.0.0/8"] } })))!.status).toBe(403);

    await signInAs(a.users.ORG_ADMIN);
    const saved = await json(await putSettings(request("/api/nms/settings", { method: "PUT", body: { allowedNetworks: ["127.0.0.1/8", "10.20.0.0/16"] } })));
    expect(saved.body).toMatchObject({ allowedNetworks: ["127.0.0.0/8", "10.20.0.0/16"] });
    expect((await putSettings(request("/api/nms/settings", { method: "PUT", body: { allowedNetworks: ["0.0.0.0/0"] } })))!.status).toBe(400);
    await signInAs(a.users.ENGINEER);
    expect((await json(await getSettings())).body).toMatchObject({ allowedNetworks: ["127.0.0.0/8", "10.20.0.0/16"], thresholds: { utilizationPct: 85 } });
    const audit = await prisma.auditEvent.findFirst({ where: { organizationId: a.id, action: "NMS_SETTINGS_UPDATED" } });
    expect(audit).not.toBeNull();
  });
});

describe("device management", () => {
  it("creates a device; credentials are stored encrypted and never returned", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const outside = await json<{ error: string }>(await createDevice(request("/api/nms/devices", { body: deviceBody({ managementIp: "192.168.50.1" }) })));
    expect(outside.status).toBe(400);
    expect(outside.body.error).toMatch(/outside the allowed management networks/);

    const created = await json<Record<string, unknown>>(await createDevice(request("/api/nms/devices", { body: deviceBody() })));
    expect(created.status).toBe(201);
    ids.device = created.body.id as string;
    expect(created.body).toMatchObject({ state: "UNKNOWN", snmpVersion: "V2C", snmpCredentialHint: "v2c community ••••ro" });
    expect(JSON.stringify(created.body)).not.toContain(COMMUNITY);
    expect(created.body).not.toHaveProperty("snmpCredentials");
    const stored = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.device } });
    expect(stored.snmpCredentials).not.toContain(COMMUNITY);

    const duplicate = await createDevice(request("/api/nms/devices", { body: deviceBody({ snmpPort: SIM_PORT + 1 }) }));
    expect(duplicate!.status).toBe(409);
    expect((await createDevice(request("/api/nms/devices", { body: deviceBody({ name: "x", pingEnabled: false, snmp: null }) })))!.status).toBe(400);
  });

  it("lets only admins add devices; every role can view", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await createDevice(request("/api/nms/devices", { body: deviceBody({ name: "noc-made", snmpPort: 1 }) })))!.status).toBe(403);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const list = await json<{ devices: Array<{ name: string }> }>(await listDevices());
    expect(list.body.devices.map((d) => d.name)).toEqual(["core-1"]);
  });

  it("keeps devices inside their organization", async () => {
    await signInAs(b.users.ORG_ADMIN);
    expect((await json<{ devices: unknown[] }>(await listDevices())).body.devices).toEqual([]);
    expect((await getDevice(request("/x"), params({ id: ids.device })))!.status).toBe(404);
    expect((await patchDevice(request("/x", { method: "PATCH", body: { name: "stolen" } }), params({ id: ids.device })))!.status).toBe(404);
    expect((await deleteDevice(request("/x", { method: "DELETE" }), params({ id: ids.device })))!.status).toBe(404);
    expect((await pollNow(request("/x", { method: "POST" }), params({ id: ids.device })))!.status).toBe(404);
  });

  it("rejects an upstream device that would create a loop", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const child = await json<{ id: string }>(await createDevice(request("/api/nms/devices", { body: deviceBody({ name: "agg-1", managementIp: "10.20.0.2", snmpPort: 161, parentId: ids.device }) })));
    expect(child.status).toBe(201);
    ids.child = child.body.id;
    const loop = await json<{ error: string }>(await patchDevice(request("/x", { method: "PATCH", body: { parentId: ids.child } }), params({ id: ids.device })));
    expect(loop.status).toBe(400);
    expect(loop.body.error).toMatch(/downstream/);
    expect((await patchDevice(request("/x", { method: "PATCH", body: { enabled: false } }), params({ id: ids.child })))!.status).toBe(200);
    expect((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.child } })).state).toBe("PAUSED");
  });
});

describe("polling a simulated device", () => {
  it("reads system details and interfaces on the first poll", async () => {
    const outcome = await pollDevice(ids.device, deps);
    expect(outcome).toMatchObject({ state: "UP", changed: true, interfaces: 3 });
    const device = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.device }, include: { interfaces: { orderBy: { ifIndex: "asc" } } } });
    expect(device).toMatchObject({ sysName: "sim-core-1", failureCount: 0, lastError: null, cpuPct: 25, memoryPct: 25 });
    expect(await prisma.nmsSample.findMany({ where: { deviceId: ids.device, metric: { in: ["cpuPct", "memoryPct"] } }, select: { metric: true, value: true }, orderBy: { metric: "asc" } }))
      .toEqual([{ metric: "cpuPct", value: 25 }, { metric: "memoryPct", value: 25 }]);
    expect(device.interfaces.map((i) => [i.name, i.operStatus, i.speedMbps])).toEqual([["xe-0/0/0", "up", 10_000], ["ge-0/0/1", "up", 1000], ["ge-0/0/2", "down", 1000]]);
    expect(device.interfaces[0].alias).toBe("Uplink");
    expect(device.interfaces[0].inBps).toBeNull(); // no rate until a second reading
    ids.uplink = device.interfaces[0].id;
    ids.port2 = device.interfaces[1].id;
  });

  it("computes traffic rates and keeps history for monitored interfaces", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await patchInterface(request("/x", { method: "PATCH", body: { monitored: true } }), params({ id: ids.uplink })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await patchInterface(request("/x", { method: "PATCH", body: { monitored: true } }), params({ id: ids.uplink })))!.status).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 1500));
    await pollDevice(ids.device, deps);
    const uplink = await prisma.nmsInterface.findUniqueOrThrow({ where: { id: ids.uplink } });
    expect(uplink.inBps! / 800_000_000).toBeGreaterThan(0.75);
    expect(uplink.inBps! / 800_000_000).toBeLessThan(1.25);
    expect(uplink.outBps! / 200_000_000).toBeGreaterThan(0.75);
    expect(uplink.outBps! / 200_000_000).toBeLessThan(1.25);

    const history = await prisma.nmsSample.findMany({ where: { deviceId: ids.device, interfaceId: { not: null } } });
    expect(new Set(history.map((s) => s.interfaceId))).toEqual(new Set([ids.uplink])); // unmonitored ports keep no history
    const graph = await json<{ points: Array<{ avg: number }>; stats: { last: number; avg: number; max: number; p95: number } }>(await samples(request(`/x?metric=inBps&interfaceId=${ids.uplink}&hours=1`), params({ id: ids.device })));
    expect(graph.status).toBe(200);
    expect(graph.body.points.length).toBe(1);
    expect(graph.body.points[0].avg).toBeCloseTo(uplink.inBps!);
    expect(graph.body.stats.last).toBeCloseTo(uplink.inBps!);
    expect(graph.body.stats.p95).toBeCloseTo(uplink.inBps!); // one sample: every statistic is that sample
    const empty = await json<{ stats: unknown; points: unknown[] }>(await samples(request(`/x?metric=outErrorsPerMin&interfaceId=${ids.port2}&hours=1`), params({ id: ids.device })));
    expect(empty.body).toMatchObject({ stats: null, points: [] });
    expect((await samples(request("/x?metric=inBps"), params({ id: ids.device })))!.status).toBe(400);
  });

  it("follows CPU and memory, and reports none for devices without HOST-RESOURCES-MIB", async () => {
    sim.setCpu([90, 90, 70, 70]);
    sim.setMemoryUsed(3_000_000);
    await pollDevice(ids.device, deps);
    expect(await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.device }, select: { cpuPct: true, memoryPct: true } })).toEqual({ cpuPct: 80, memoryPct: 75 });
    const graph = await json<{ points: Array<{ max: number }> }>(await samples(request("/x?metric=cpuPct&hours=1"), params({ id: ids.device })));
    expect(graph.status).toBe(200);
    expect(graph.body.points.at(-1)!.max).toBe(80);

    const bare = await startSimulatedDevice({ port: SIM_PORT + 1, community: COMMUNITY, sysName: "bare", interfaces: [{ name: "eth0", speedMbps: 100 }] });
    try {
      const reading = await readDevice({ address: "127.0.0.1", port: SIM_PORT + 1, credentials: { version: "V2C", community: COMMUNITY } });
      expect(reading).toMatchObject({ sysName: "bare", cpuPct: null, memoryPct: null });
      expect(reading.interfaces).toHaveLength(1);
    } finally {
      await bare.stop();
    }
  });

  it("detects optical, electrical and virtual ports, and keeps a NOC correction", async () => {
    const ccr = await startSimulatedDevice({
      port: SIM_PORT + 2, community: COMMUNITY, sysName: "ccr-like", interfaces: [
        { name: "ether1", speedMbps: 1000 },
        { name: "sfp-sfpplus1", speedMbps: 10_000 },
        { name: "sfp-sfpplus2", speedMbps: 1000, mauTypeOid: "1.3.6.1.2.1.26.4.30" },
        { name: "vlan10", speedMbps: 10_000, ifType: 135 },
        { name: "ge-0/0/9", speedMbps: 10_000, mauTypeOid: "1.3.6.1.2.1.26.4.35" },
      ],
    });
    try {
      const device = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "ccr-like", kind: "ROUTER", managementIp: "127.0.0.1", snmpPort: SIM_PORT + 2, pingEnabled: false, snmpVersion: "V2C", snmpCredentials: (await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.device } })).snmpCredentials } });
      expect((await pollDevice(device.id, deps)).state).toBe("UP");
      const read = async () => (await prisma.nmsInterface.findMany({ where: { deviceId: device.id }, orderBy: { ifIndex: "asc" }, select: { id: true, name: true, media: true, mediaSource: true, mediaDetail: true, mediaOverride: true } }));
      expect((await read()).map(({ name, media, mediaSource, mediaDetail }) => [name, media, mediaSource, mediaDetail])).toEqual([
        ["ether1", "ELECTRICAL", "NAME", "Copper port"],
        ["sfp-sfpplus1", "OPTICAL", "NAME", "SFP slot"],
        ["sfp-sfpplus2", "ELECTRICAL", "TRANSCEIVER", "1000BASE-T"],
        ["vlan10", "VIRTUAL", "IF_TYPE", "VLAN"],
        ["ge-0/0/9", "OPTICAL", "TRANSCEIVER", "10GBASE-LR"],
      ]);

      const sfp = (await read())[1];
      await signInAs(a.users.ENGINEER);
      expect((await patchInterface(request("/x", { method: "PATCH", body: { mediaOverride: "ELECTRICAL" } }), params({ id: sfp.id })))!.status).toBe(403);
      await signInAs(a.users.NOC_ENGINEER);
      expect((await patchInterface(request("/x", { method: "PATCH", body: { mediaOverride: "FIBRE" } }), params({ id: sfp.id })))!.status).toBe(400);
      const corrected = await json<{ media: string; mediaOverride: string }>(await patchInterface(request("/x", { method: "PATCH", body: { mediaOverride: "ELECTRICAL" } }), params({ id: sfp.id })));
      expect(corrected.body).toMatchObject({ media: "OPTICAL", mediaOverride: "ELECTRICAL" });
      await pollDevice(device.id, deps);
      expect((await read())[1]).toMatchObject({ media: "OPTICAL", mediaOverride: "ELECTRICAL" }); // detection refreshed, correction kept
      await patchInterface(request("/x", { method: "PATCH", body: { mediaOverride: null } }), params({ id: sfp.id }));
      expect((await read())[1].mediaOverride).toBeNull();
      await prisma.nmsDevice.delete({ where: { id: device.id } });
    } finally {
      await ccr.stop();
    }
  });

  it("lists the busiest physical ports and a compact state snapshot, per organization", async () => {
    // Fresh rates: the simulator refreshes counters every 250 ms, so polls a moment apart can read the same values.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await pollDevice(ids.device, deps);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const list = await json<{ busiest: Array<{ name: string; deviceName: string; utilization: number }> }>(await listDevices());
    expect(list.body.busiest[0]).toMatchObject({ name: "xe-0/0/0", deviceName: "core-1" });
    expect(list.body.busiest[0].utilization).toBeGreaterThan(0.05); // ≈800 Mb/s on 10 Gb/s
    expect(list.body.busiest[0].utilization).toBeLessThan(0.11);
    const snapshot = await json<{ devices: Array<{ name: string; state: string }> }>(await states());
    expect(snapshot.body.devices.map((d) => d.name)).toEqual(["agg-1", "core-1"]);
    await signInAs(b.users.CUSTOMER_SUPPORT);
    expect((await json<{ devices: unknown[] }>(await states())).body.devices).toEqual([]);
    expect((await json<{ busiest: unknown[] }>(await listDevices())).body.busiest).toEqual([]);
  });

  it("follows a port going down", async () => {
    sim.setInterfaceUp(2, false);
    expect((await pollDevice(ids.device, deps)).state).toBe("UP");
    const port = await prisma.nmsInterface.findUniqueOrThrow({ where: { id: ids.port2 } });
    expect(port.operStatus).toBe("down");
    // The change happened moments ago, not at boot.
    expect(Math.abs(port.lastChangeAt!.getTime() - Date.now())).toBeLessThan(5000);
    sim.setInterfaceUp(2, true);
  });

  it("reports DOWN only after two silent polls, and recovers when it answers again", async () => {
    await sim.unplug();
    const first = await pollDevice(ids.device, deps);
    expect(first).toMatchObject({ state: "UP", changed: false });
    const second = await pollDevice(ids.device, deps);
    expect(second).toMatchObject({ previous: "UP", state: "DOWN", changed: true });
    const down = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.device } });
    expect(down.lastError).toMatch(/No reply to SNMP\. SNMP request timed out\./);
    await sim.plugIn();
    expect(await pollDevice(ids.device, deps)).toMatchObject({ previous: "DOWN", state: "UP", changed: true });
  });

  it("reports DEGRADED when the device answers ping but rejects the SNMP credentials", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await patchDevice(request("/x", { method: "PATCH", body: { pingEnabled: true, snmp: { version: "V2C", community: "wrong-community" } } }), params({ id: ids.device })))!.status).toBe(200);
    pingReply = true;
    await pollDevice(ids.device, deps);
    const outcome = await pollDevice(ids.device, deps);
    expect(outcome.state).toBe("DEGRADED");
    expect(outcome.error).toMatch(/Answers ping but not SNMP/);
    expect(await prisma.nmsSample.count({ where: { deviceId: ids.device, metric: "rttMs" } })).toBe(2);
    // Restore working credentials (omitting snmp on a later PATCH keeps them).
    await patchDevice(request("/x", { method: "PATCH", body: { snmp: { version: "V2C", community: COMMUNITY } } }), params({ id: ids.device }));
    await patchDevice(request("/x", { method: "PATCH", body: { pollIntervalSec: 120 } }), params({ id: ids.device }));
    pingReply = false;
    expect((await pollDevice(ids.device, deps)).state).toBe("UP");
  });

  it("polls due devices once per cycle and skips addresses outside the allowed networks", async () => {
    await prisma.nmsDevice.update({ where: { id: ids.device }, data: { nextPollAt: new Date(0) } });
    const outcomes = await runPollCycle({ deps, organizationId: a.id });
    expect(outcomes.map((o) => o.deviceId)).toEqual([ids.device]); // the paused device is not polled
    expect(await runPollCycle({ deps, organizationId: a.id })).toEqual([]); // not due again yet

    await signInAs(a.users.ORG_ADMIN);
    await putSettings(request("/api/nms/settings", { method: "PUT", body: { allowedNetworks: ["10.20.0.0/16"] } }));
    const skipped = await pollDevice(ids.device, deps);
    expect(skipped.skipped).toBe("NOT_ALLOWED");
    await putSettings(request("/api/nms/settings", { method: "PUT", body: { allowedNetworks: ["127.0.0.0/8", "10.20.0.0/16"] } }));
  });

  it("retries a poll that failed part-way at the normal interval, not after the 5-minute claim", async () => {
    await prisma.nmsDevice.update({ where: { id: ids.device }, data: { nextPollAt: new Date(0) } });
    const now = new Date();
    const broken = { ...deps, now: () => now, readDevice: async () => ({ interfaces: null }) as unknown as Awaited<ReturnType<typeof deps.readDevice>> };
    const [outcome] = await runPollCycle({ deps: broken, organizationId: a.id });
    expect(outcome.error).toBeTruthy();
    const device = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.device } });
    expect(device.nextPollAt.getTime()).toBe(now.getTime() + device.pollIntervalSec * 1000);
    expect(device.lastError).toBe(outcome.error);
  });

  it("polls on demand for NOC and admins only", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    expect((await pollNow(request("/x", { method: "POST" }), params({ id: ids.device })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    const polled = await json<{ outcome: { state: string }; device: Record<string, unknown> }>(await pollNow(request("/x", { method: "POST" }), params({ id: ids.device })));
    expect(polled.status).toBe(200);
    expect(polled.body.outcome.state).toBe("UP");
    expect(polled.body.device).not.toHaveProperty("snmpCredentials");
    expect((await pollNow(request("/x", { method: "POST" }), params({ id: ids.child })))!.status).toBe(409); // paused
  });
});

describe("CSV import", () => {
  it("imports nothing when any row has a problem", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const csv = ["name,kind,ip,snmp,community,parent", "dist-1,switch,10.20.1.1,v2c,ro-1,core-1", "dist-2,switch,172.16.0.1,v2c,ro-2,", "dist-3,switch,10.20.1.3,v2c,ro-3,nowhere"].join("\n");
    const result = await json<{ issues: Array<{ row: number; message: string }> }>(await importDevices(request("/x", { body: { csv } })));
    expect(result.status).toBe(400);
    expect(result.body.issues).toEqual([
      { row: 3, message: "172.16.0.1 is outside the allowed management networks." },
      { row: 4, message: 'No device named "nowhere" in this file or already monitored.' },
    ]);
    expect(await prisma.nmsDevice.count({ where: { organizationId: a.id, name: { startsWith: "dist-" } } })).toBe(0);
  });

  it("reports format and database problems together", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const csv = ["name,kind,ip", "far-1,router,172.16.0.1", "odd-1,toaster,10.20.9.9", "core-1,router,10.20.9.10"].join("\n");
    const result = await json<{ issues: Array<{ row: number; message: string }> }>(await importDevices(request("/x", { body: { csv } })));
    expect(result.status).toBe(400);
    expect(result.body.issues.map((i) => i.row)).toEqual([2, 3, 4]);
    expect(result.body.issues[1].message).toMatch(/kind must be/);
    expect(result.body.issues[2].message).toMatch(/already exists/);
  });

  it("imports a valid file, linking parents in the file and existing devices", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const csv = ["name,kind,ip,snmp,community,parent", "dist-2,switch,10.20.1.2,v2c,ro-2,dist-1", "dist-1,switch,10.20.1.1,v2c,ro-1,core-1"].join("\n");
    const result = await json<{ created: number }>(await importDevices(request("/x", { body: { csv } })));
    expect(result.status).toBe(201);
    expect(result.body.created).toBe(2);
    const rows = await prisma.nmsDevice.findMany({ where: { organizationId: a.id, name: { startsWith: "dist-" } }, select: { name: true, parent: { select: { name: true } }, snmpCredentialHint: true }, orderBy: { name: "asc" } });
    expect(rows).toEqual([
      { name: "dist-1", parent: { name: "core-1" }, snmpCredentialHint: "v2c community ••••-1" },
      { name: "dist-2", parent: { name: "dist-1" }, snmpCredentialHint: "v2c community ••••-2" },
    ]);
  });
});

describe("deleting a device", () => {
  it("removes its interfaces and history and records who did it", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await deleteDevice(request("/x", { method: "DELETE" }), params({ id: ids.device })))!.status).toBe(200);
    expect(await prisma.nmsInterface.count({ where: { deviceId: ids.device } })).toBe(0);
    expect(await prisma.nmsSample.count({ where: { deviceId: ids.device } })).toBe(0);
    expect((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.child } })).parentId).toBeNull();
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "NMS_DEVICE_DELETED", entityId: ids.device } })).toBe(1);
  });
});
