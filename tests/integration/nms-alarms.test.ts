import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as listAlarms } from "@/app/api/nms/alarms/route";
import { GET as getAlarm } from "@/app/api/nms/alarms/[id]/route";
import { POST as alarmActionRoute } from "@/app/api/nms/alarms/[id]/actions/route";
import { GET as events } from "@/app/api/nms/events/route";
import { GET as listMaintenance, POST as createMaintenance } from "@/app/api/nms/maintenance/route";
import { POST as endMaintenance } from "@/app/api/nms/maintenance/[id]/end/route";
import { GET as getSettings, PUT as putSettings } from "@/app/api/nms/settings/route";
import { GET as stream } from "@/app/api/nms/stream/route";
import { encryptCredentials } from "@/lib/nms/credentials";
import { closeLiveHub, publish } from "@/lib/nms/live";
import { afterPolls, defaultPollDeps, pollDevice, type PollDeps } from "@/lib/nms/poller";
import { readDevice } from "@/lib/nms/snmp";
import { startSimulatedDevice, type SimulatedDevice, type SimulatedInterface } from "@/lib/nms/simulator";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * P7 N2: alarms raised by the poller against simulated devices, suppression
 * behind a down upstream device and in maintenance windows, NOC actions, the
 * event feed and the live stream.
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const COMMUNITY = "alarm-test-ro";
const BASE_PORT = 17_000 + Math.floor(Math.random() * 800);
const deps: PollDeps = { ...defaultPollDeps, ping: async () => ({ ok: false, rttMs: null }), readDevice: (t) => readDevice({ ...t, timeoutMs: 400, retries: 0 }) };
const sims: Record<string, SimulatedDevice> = {};
const ids = {} as Record<string, string>;
const json = <T = Record<string, unknown>>(r: Response | undefined | null) => readJson<T>(r);

const corePorts: SimulatedInterface[] = [
  { name: "sfp-sfpplus1", alias: "Uplink", speedMbps: 10_000, inBps: 1e9, outBps: 2e8 },
  { name: "ether2", speedMbps: 1000, inBps: 1e6, outBps: 1e6 },
];
async function startCore() { return startSimulatedDevice({ port: BASE_PORT, community: COMMUNITY, sysName: "core", interfaces: corePorts, cpuLoads: [10, 10, 10, 10], memory: { sizeKb: 1000, usedKb: 300 } }); }
async function startAgg() { return startSimulatedDevice({ port: BASE_PORT + 1, community: COMMUNITY, sysName: "agg", interfaces: [{ name: "ether1", speedMbps: 1000 }] }); }

/** Poll devices and run the end-of-cycle step, as the poller does. */
async function cycle(...deviceIds: string[]) {
  const outcomes = [];
  for (const id of deviceIds) outcomes.push(await pollDevice(id, deps));
  await afterPolls(outcomes);
  return outcomes;
}
const openAlarms = (deviceId?: string) => prisma.nmsAlarm.findMany({ where: { organizationId: a.id, state: { not: "CLEARED" }, ...(deviceId ? { deviceId } : {}) }, orderBy: { openedAt: "asc" } });
const act = (alarmId: string, action: string, note?: string) => alarmActionRoute(request("/x", { body: { action, ...(note ? { note } : {}) } }), params({ id: alarmId }));

beforeAll(async () => {
  a = await createOrg("Alarms A");
  b = await createOrg("Alarms B");
  sims.core = await startCore();
  sims.agg = await startAgg();
  await prisma.organization.update({ where: { id: a.id }, data: { settings: { nms: { allowedNetworks: ["127.0.0.0/8"], thresholds: { holdSeconds: 0, flapWindowMinutes: 15 } } } } });
  const credentials = encryptCredentials({ version: "V2C", community: COMMUNITY });
  const core = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "core", kind: "ROUTER", managementIp: "127.0.0.1", snmpPort: BASE_PORT, pingEnabled: false, snmpVersion: "V2C", snmpCredentials: credentials } });
  const agg = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "agg", kind: "SWITCH", managementIp: "127.0.0.1", snmpPort: BASE_PORT + 1, pingEnabled: false, snmpVersion: "V2C", snmpCredentials: credentials, parentId: core.id } });
  ids.core = core.id; ids.agg = agg.id;
});

afterAll(async () => {
  for (const sim of Object.values(sims)) await sim.stop();
  await closeLiveHub();
});

describe("alarm thresholds in settings", () => {
  it("returns effective limits and keeps fields that are not sent", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const before = await json<{ thresholds: { holdSeconds: number; utilizationPct: number } }>(await getSettings());
    expect(before.body.thresholds).toMatchObject({ holdSeconds: 0, utilizationPct: 85 });
    const saved = await json<{ allowedNetworks: string[]; thresholds: { utilizationPct: number; holdSeconds: number } }>(await putSettings(request("/x", { method: "PUT", body: { thresholds: { utilizationPct: 80 } } })));
    expect(saved.body).toMatchObject({ allowedNetworks: ["127.0.0.0/8"], thresholds: { utilizationPct: 80, holdSeconds: 0 } });
    expect((await putSettings(request("/x", { method: "PUT", body: { thresholds: { utilizationPct: 300 } } })))!.status).toBe(400);
    await putSettings(request("/x", { method: "PUT", body: { thresholds: { utilizationPct: 85 } } }));
  });
});

describe("alarms from polling", () => {
  it("starts quiet for healthy devices", async () => {
    await cycle(ids.core, ids.agg);
    expect(await openAlarms()).toEqual([]);
  });

  it("opens, clears and reopens (flapping) a port-down alarm, logging each step", async () => {
    sims.core.setInterfaceUp(2, false);
    await cycle(ids.core);
    let [alarm] = await openAlarms(ids.core);
    expect(alarm).toMatchObject({ type: "INTERFACE_DOWN", severity: "MINOR", title: "ether2 on core is down", state: "OPEN", occurrences: 1 });

    sims.core.setInterfaceUp(2, true);
    await cycle(ids.core);
    expect(await openAlarms(ids.core)).toEqual([]);

    sims.core.setInterfaceUp(2, false);
    await cycle(ids.core);
    [alarm] = await openAlarms(ids.core);
    expect(alarm).toMatchObject({ type: "INTERFACE_DOWN", occurrences: 2 });
    const timeline = await prisma.nmsAlarmEvent.findMany({ where: { alarmId: alarm.id }, orderBy: { id: "asc" } });
    expect(timeline.map((e) => e.kind)).toEqual(["OPENED", "CLEARED", "REOPENED"]);
    ids.portAlarm = alarm.id;
  });

  it("raises high utilisation on a port that keeps history", async () => {
    const uplink = await prisma.nmsInterface.findFirstOrThrow({ where: { deviceId: ids.core, name: "sfp-sfpplus1" } });
    await prisma.nmsInterface.update({ where: { id: uplink.id }, data: { monitored: true } });
    // 99 % of 10 Gb/s, measured over 2.6 s: the simulator moves its counters every 250 ms, so a reading
    // can be off by one step (±10 % here) and still stays above the 85 % alarm level (it was ±20 % over 1.2 s).
    sims.core.setTraffic(1, 9.9e9, 1e8);
    await new Promise((r) => setTimeout(r, 2600));
    await cycle(ids.core);
    await new Promise((r) => setTimeout(r, 2600));
    await cycle(ids.core);
    const util = (await openAlarms(ids.core)).find((x) => x.type === "HIGH_UTILIZATION");
    expect(util).toMatchObject({ interfaceId: uplink.id, severity: "WARNING" });
    // The title shows the latest reading, which stays above the 80 % clear level.
    const shown = Number(util!.title.match(/^sfp-sfpplus1 on core is (\d+) % full$/)?.[1]);
    expect(shown).toBeGreaterThanOrEqual(80);
    sims.core.setTraffic(1, 1e9, 2e8);
  });

  it("raises high CPU when one processor is pinned, even with a low average", async () => {
    sims.core.setCpu([99, 5, 5, 5]);
    await cycle(ids.core);
    const cpu = (await openAlarms(ids.core)).find((x) => x.type === "HIGH_CPU");
    expect(cpu?.detail).toBe("CPU busiest processor 99 % (average 29 %)");
    expect((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.core } })).cpuMaxPct).toBe(99);
    sims.core.setCpu([10, 10, 10, 10]);
    await cycle(ids.core);
    expect((await openAlarms(ids.core)).some((x) => x.type === "HIGH_CPU")).toBe(false);
  });

  it("files a downstream device and the root device's port alarms under the root-cause alarm", async () => {
    await sims.core.unplug();
    await sims.agg.unplug();
    await cycle(ids.core, ids.agg);
    await cycle(ids.core, ids.agg); // second silent poll confirms DOWN
    const coreDown = (await openAlarms(ids.core)).find((x) => x.type === "DEVICE_DOWN")!;
    const aggDown = (await openAlarms(ids.agg)).find((x) => x.type === "DEVICE_DOWN")!;
    expect(coreDown).toMatchObject({ severity: "CRITICAL", title: "core is down", suppressedReason: null });
    expect(aggDown).toMatchObject({ severity: "MAJOR", suppressedReason: "UPSTREAM_DOWN", parentAlarmId: coreDown.id });
    expect(await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: ids.portAlarm } })).toMatchObject({ suppressedReason: "UPSTREAM_DOWN", parentAlarmId: coreDown.id });
    ids.coreDown = coreDown.id; ids.aggDown = aggDown.id;

    await signInAs(a.users.CUSTOMER_SUPPORT);
    const active = await json<{ counts: Record<string, number>; suppressed: number; alarms: Array<{ id: string; _count: { childAlarms: number } }> }>(await listAlarms(request("/api/nms/alarms")));
    expect(active.body.counts.CRITICAL).toBe(1);
    expect(active.body.suppressed).toBeGreaterThanOrEqual(2);
    expect(active.body.alarms[0].id).toBe(coreDown.id); // most severe first
    expect(active.body.alarms[0]._count.childAlarms).toBeGreaterThanOrEqual(2);
  });

  it("surfaces the downstream alarm when the root recovers but the downstream device does not", async () => {
    await sims.core.plugIn();
    await cycle(ids.core, ids.agg);
    expect(await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: ids.coreDown } })).toMatchObject({ state: "CLEARED" });
    expect(await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: ids.aggDown } })).toMatchObject({ suppressedReason: null, parentAlarmId: null });
    const kinds = (await prisma.nmsAlarmEvent.findMany({ where: { alarmId: ids.aggDown }, orderBy: { id: "asc" } })).map((e) => e.kind);
    expect(kinds).toEqual(["OPENED", "SUPPRESSED", "SURFACED"]);
  });

  it("raises a restart alarm when a device comes back with its uptime reset", async () => {
    // The switch had been running a day before it went down…
    await prisma.nmsDevice.update({ where: { id: ids.agg }, data: { uptimeSeconds: 86_400 } });
    await sims.agg.stop();
    sims.agg = await startAgg(); // …and comes back as a fresh agent: uptime starts again from zero
    await cycle(ids.agg);
    const aggAlarms = await openAlarms(ids.agg);
    expect(aggAlarms.map((x) => x.type)).toEqual(["DEVICE_REBOOTED"]);
    expect(aggAlarms[0]).toMatchObject({ severity: "WARNING", title: "agg restarted" });
  });
});

describe("maintenance windows", () => {
  it("holds back alarms of the device and everything downstream, then surfaces them", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await createMaintenance(request("/x", { body: { deviceId: ids.core, durationMinutes: 60, reason: "Fibre splice" } })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await createMaintenance(request("/x", { body: { deviceId: ids.core, siteAssetId: ids.core, durationMinutes: 60, reason: "x x x" } })))!.status).toBe(400);
    const created = await json<{ id: string }>(await createMaintenance(request("/x", { body: { deviceId: ids.core, durationMinutes: 60, reason: "Line card swap" } })));
    expect(created.status).toBe(201);
    for (const alarm of await openAlarms()) expect(alarm.suppressedReason).toBe("MAINTENANCE");

    const windows = await json<Array<{ status: string; device: { name: string } }>>(await listMaintenance());
    expect(windows.body).toMatchObject([{ status: "ACTIVE", device: { name: "core" } }]);

    expect((await endMaintenance(request("/x", { method: "POST" }), params({ id: created.body.id })))!.status).toBe(200);
    for (const alarm of await openAlarms()) expect(alarm.suppressedReason).toBeNull();
    expect((await endMaintenance(request("/x", { method: "POST" }), params({ id: created.body.id })))!.status).toBe(409);
  });
});

describe("working an alarm", () => {
  it("lets NOC acknowledge, comment and clear, records who did it, and refuses other roles and organizations", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await act(ids.portAlarm, "acknowledge"))!.status).toBe(403);
    await signInAs(b.users.NOC_ENGINEER);
    expect((await act(ids.portAlarm, "acknowledge"))!.status).toBe(404);
    expect((await getAlarm(request("/x"), params({ id: ids.portAlarm })))!.status).toBe(404);

    await signInAs(a.users.NOC_ENGINEER);
    expect((await json(await act(ids.portAlarm, "acknowledge", "Customer port, checking with field team"))).body).toMatchObject({ state: "ACKNOWLEDGED", acknowledgedById: a.users.NOC_ENGINEER.id });
    expect((await act(ids.portAlarm, "acknowledge"))!.status).toBe(409);
    expect((await act(ids.portAlarm, "note"))!.status).toBe(400);
    await act(ids.portAlarm, "note", "Patch cable replaced");
    expect((await json(await act(ids.portAlarm, "clear"))).body).toMatchObject({ state: "CLEARED", clearedById: a.users.NOC_ENGINEER.id });

    const detail = await json<{ events: Array<{ kind: string; note: string | null; actor: { displayName: string } | null }> }>(await getAlarm(request("/x"), params({ id: ids.portAlarm })));
    expect(detail.body.events.slice(-3).map((e) => [e.kind, e.actor?.displayName])).toEqual([
      ["ACKNOWLEDGED", a.users.NOC_ENGINEER.name], ["NOTE", a.users.NOC_ENGINEER.name], ["CLEARED", a.users.NOC_ENGINEER.name],
    ]);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, entityId: ids.portAlarm, action: { startsWith: "NMS_ALARM_" } } })).toBe(3);
  });

  it("lists cleared alarms in the history view", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const history = await json<{ alarms: Array<{ id: string; state: string }> }>(await listAlarms(request("/api/nms/alarms?view=history&days=1")));
    expect(history.body.alarms.find((x) => x.id === ids.portAlarm)?.state).toBe("CLEARED");
    expect((await listAlarms(request("/api/nms/alarms?view=everything")))!.status).toBe(400);
  });
});

describe("event feed and live stream", () => {
  it("returns a starting cursor, then only newer events of the caller's organization", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const start = await json<{ cursor: string; events: unknown[] }>(await events(request("/api/nms/events")));
    expect(start.body.events).toEqual([]);
    await signInAs(a.users.NOC_ENGINEER);
    const target = (await openAlarms())[0];
    await act(target.id, "note", "Watching it");
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const after = await json<{ cursor: string; events: Array<{ kind: string; alarm: { id: string; title: string } }> }>(await events(request(`/api/nms/events?after=${start.body.cursor}`)));
    expect(after.body.events.map((e) => [e.kind, e.alarm.id])).toEqual([["NOTE", target.id]]);
    expect(BigInt(after.body.cursor)).toBeGreaterThan(BigInt(start.body.cursor));
    await signInAs(b.users.CUSTOMER_SUPPORT);
    expect((await json<{ events: unknown[] }>(await events(request(`/api/nms/events?after=${start.body.cursor}`)))).body.events).toEqual([]);
    expect((await events(request("/api/nms/events?after=abc")))!.status).toBe(400);
  });

  it("streams a wake-up to the organization's browsers when something changes, and nothing for other organizations", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const controller = new AbortController();
    const response = (await stream(new Request("http://integration.test/api/nms/stream", { signal: controller.signal })))!;
    expect(response.headers.get("content-type")).toMatch(/text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const read = async (ms: number) => {
      const timer = new Promise<string>((resolve) => setTimeout(() => resolve(""), ms));
      const chunk = reader.read().then((r) => (r.value ? decoder.decode(r.value) : ""));
      return Promise.race([chunk, timer]);
    };
    expect(await read(2000)).toContain(": connected");
    await new Promise((r) => setTimeout(r, 500)); // LISTEN connection established
    await publish([b.id], "alarm");
    await publish([a.id], "alarm");
    let received = "";
    for (let i = 0; i < 5 && !received.includes("event: nms"); i += 1) received += await read(1500);
    expect(received).toContain("event: nms");
    expect(received).toContain('"k":"alarm"');
    expect(received.match(/event: nms/g)?.length).toBe(1); // org B's signal did not reach org A
    controller.abort();
    await reader.cancel().catch(() => {});
  });
});
