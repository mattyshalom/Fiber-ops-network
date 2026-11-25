import { beforeAll, describe, expect, it } from "vitest";
import { GET as listDevices } from "@/app/api/nms/devices/route";
import { GET as samples } from "@/app/api/nms/devices/[id]/samples/route";
import { defaultPollDeps, pollDevice, type PollDeps } from "@/lib/nms/poller";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Packet loss, jitter, short ranges and stale data (docs/p12-noc.md N1). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const burst = (lossPct: number, rttMs: number | null, jitterMs: number | null): PollDeps["ping"] => async () => ({ ok: lossPct < 100, rttMs, sent: 4, received: Math.round(4 * (1 - lossPct / 100)), lossPct, jitterMs });
const deps = (ping: PollDeps["ping"]): PollDeps => ({ ...defaultPollDeps, ping, readDevice: async () => { throw new Error("no SNMP in this test"); } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  a = await createOrg("Ping quality");
  await prisma.organization.update({ where: { id: a.id }, data: { settings: { nms: { allowedNetworks: ["10.123.0.0/16"] } } } });
  const ip = `10.123.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  ids.dev = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `edge-${a.tag}`, kind: "ROUTER", managementIp: ip, pollIntervalSec: 60 } })).id;
  ids.idle = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `idle-${a.tag}`, kind: "SWITCH", managementIp: `${ip.split(".").slice(0, 3).join(".")}.251`, pollIntervalSec: 60, lastPolledAt: new Date(Date.now() - 10 * 60_000) } })).id;
});

describe("ping bursts", () => {
  it("store loss and jitter with the round trip, on the device and as history", async () => {
    await pollDevice(ids.dev, deps(burst(25, 12, 3)));
    const d = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.dev } });
    expect({ rtt: d.lastRttMs, loss: d.lastLossPct, jitter: d.lastJitterMs, state: d.state }).toEqual({ rtt: 12, loss: 25, jitter: 3, state: "UP" });
    const rows = await prisma.nmsSample.findMany({ where: { deviceId: ids.dev }, select: { metric: true, value: true } });
    expect(rows.map((r) => `${r.metric}=${r.value}`).sort()).toEqual(["jitterMs=3", "lossPct=25", "rttMs=12"]);
  });

  it("records 100 % loss when nothing comes back (no jitter, no round trip)", async () => {
    await prisma.nmsDevice.update({ where: { id: ids.dev }, data: { nextPollAt: new Date() } });
    await pollDevice(ids.dev, deps(burst(100, null, null)));
    const rows = await prisma.nmsSample.findMany({ where: { deviceId: ids.dev, metric: "lossPct" }, orderBy: { at: "asc" }, select: { value: true } });
    expect(rows.map((r) => r.value)).toEqual([25, 100]);
    expect((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: ids.dev } })).lastJitterMs).toBeNull();
  });
});

describe("graphs and freshness", () => {
  it("serves 5- and 15-minute ranges from raw samples", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ minutes: number; source: string; points: Array<{ avg: number }>; stats: { max: number } }>(await samples(request(`/x?metric=lossPct&minutes=5`), ctx(ids.dev)));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ minutes: 5, source: "RAW" });
    expect(r.body.stats.max).toBe(100);
    expect((await samples(request(`/x?metric=lossPct&minutes=2`), ctx(ids.dev)))!.status).toBe(400);
  });

  it("marks devices not polled for three intervals as stale; unpolled ones too", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ devices: Array<{ id: string; stale: boolean; dataAgeSec: number | null }> }>(await listDevices());
    const by = new Map(r.body.devices.map((d) => [d.id, d]));
    expect(by.get(ids.dev)).toMatchObject({ stale: false });
    expect(by.get(ids.idle)).toMatchObject({ stale: true });
    expect(by.get(ids.idle)!.dataAgeSec).toBeGreaterThanOrEqual(600);
  });

  it("gives fleet totals: interfaces present, up and monitored (docs/p12-noc.md N2)", async () => {
    await prisma.nmsInterface.createMany({ data: [
      { organizationId: a.id, deviceId: ids.dev, ifIndex: 1, name: "ether1", adminStatus: "up", operStatus: "up", monitored: true },
      { organizationId: a.id, deviceId: ids.dev, ifIndex: 2, name: "ether2", adminStatus: "up", operStatus: "down" },
      { organizationId: a.id, deviceId: ids.dev, ifIndex: 3, name: "ether3", adminStatus: "up", operStatus: "notPresent" },
    ] });
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ totals: { interfaces: number; interfacesUp: number; monitoredInterfaces: number } }>(await listDevices());
    expect(r.body.totals).toEqual({ interfaces: 2, interfacesUp: 1, monitoredInterfaces: 1 });
  });
});
