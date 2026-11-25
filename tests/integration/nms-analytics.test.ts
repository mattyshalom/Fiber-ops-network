import { beforeAll, describe, expect, it } from "vitest";
import { GET as analytics } from "@/app/api/nms/analytics/route";
import { availabilityTrend } from "@/lib/nms/analytics";
import { clearModuleCache } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Network analytics from collected samples (docs/p12-noc.md N3). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000);

type Body = {
  performance: Array<{ id: string; name: string; rtt: { avg: number; p95: number } | null; loss: { avg: number } | null; jitter: { avg: number } | null }>;
  traffic: { topIn: Array<{ id: string; inAvg: number }>; topOut: Array<{ id: string; outAvg: number }>; topDevices: Array<{ id: string; inAvg: number; outAvg: number; ports: number }>; monitoredPorts: number };
  errors: Array<{ id: string; avgPerMin: number; peakPerMin: number }>;
  changes: Array<{ id: string; operStatus: string }>;
  events: Array<{ kind: string; alarm: { title: string } }>;
  availability: { days: Array<{ day: string; availabilityPct: number | null }> };
};

beforeAll(async () => {
  a = await createOrg("Analytics");
  b = await createOrg("Analytics other");
  const dev = (organizationId: string, name: string, ip: string) => prisma.nmsDevice.create({ data: { organizationId, name, kind: "ROUTER", managementIp: ip, state: "UP", createdAt: minsAgo(3 * 1440) } });
  ids.core = (await dev(a.id, `core-${a.tag}`, "10.31.0.1")).id;
  ids.edge = (await dev(a.id, `edge-${a.tag}`, "10.31.0.2")).id;
  ids.other = (await dev(b.id, `other-${b.tag}`, "10.31.0.3")).id;
  const port = (deviceId: string, organizationId: string, ifIndex: number, name: string, extra: Record<string, unknown> = {}) =>
    prisma.nmsInterface.create({ data: { organizationId, deviceId, ifIndex, name, adminStatus: "up", operStatus: "up", monitored: true, speedMbps: 1000, ...extra } });
  ids.uplink = (await port(ids.core, a.id, 1, "sfp1")).id;
  ids.access = (await port(ids.core, a.id, 2, "ether2", { operStatus: "down", lastChangeAt: minsAgo(30) })).id;
  ids.edgePort = (await port(ids.edge, a.id, 1, "ether1")).id;
  ids.otherPort = (await port(ids.other, b.id, 1, "ether1")).id;
  const s = (organizationId: string, deviceId: string, metric: string, values: number[], interfaceId?: string) =>
    values.map((value, i) => ({ organizationId, deviceId, interfaceId: interfaceId ?? null, metric, value, at: minsAgo(50 - i * 10) }));
  await prisma.nmsSample.createMany({ data: [
    ...s(a.id, ids.core, "rttMs", [10, 20, 30, 40]), ...s(a.id, ids.core, "lossPct", [0, 0, 25, 25]), ...s(a.id, ids.core, "jitterMs", [2, 4]),
    ...s(a.id, ids.edge, "rttMs", [2, 2]), ...s(a.id, ids.edge, "lossPct", [0, 0]),
    ...s(a.id, ids.core, "inBps", [800e6, 600e6], ids.uplink), ...s(a.id, ids.core, "outBps", [100e6, 100e6], ids.uplink),
    ...s(a.id, ids.edge, "inBps", [50e6, 50e6], ids.edgePort), ...s(a.id, ids.edge, "outBps", [300e6, 500e6], ids.edgePort),
    ...s(a.id, ids.core, "inErrorsPerMin", [0, 6], ids.access), ...s(a.id, ids.core, "outErrorsPerMin", [0, 2], ids.access),
    ...s(b.id, ids.other, "rttMs", [999]), ...s(b.id, ids.other, "inBps", [9e9], ids.otherPort),
  ] });
  const alarm = await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: ids.edge, type: "DEVICE_DOWN", severity: "CRITICAL", state: "CLEARED", title: `edge-${a.tag} is down`, openedAt: minsAgo(40), clearedAt: minsAgo(25) } });
  await prisma.nmsAlarmEvent.createMany({ data: [
    { organizationId: a.id, alarmId: alarm.id, kind: "OPENED", at: minsAgo(40) },
    { organizationId: a.id, alarmId: alarm.id, kind: "CLEARED", at: minsAgo(25) },
  ] });
});

describe("network analytics", () => {
  it("compares response time, loss and jitter per device, worst first", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Body>(await analytics(request("/api/nms/analytics?hours=1")));
    expect(r.status).toBe(200);
    expect(r.body.performance.map((p) => p.name)).toEqual([`core-${a.tag}`, `edge-${a.tag}`]); // the other organization's device is not here
    const core = r.body.performance[0];
    expect(core.rtt?.avg).toBe(25);
    expect(core.rtt?.p95).toBeCloseTo(38.5);
    expect(core.loss?.avg).toBe(12.5);
    expect(core.jitter?.avg).toBe(3);
  });

  it("ranks ports by inbound and outbound separately, and devices by both", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const t = (await readJson<Body>(await analytics(request("/api/nms/analytics?hours=1")))).body.traffic;
    expect(t.topIn.map((p) => [p.id, p.inAvg])).toEqual([[ids.uplink, 700e6], [ids.edgePort, 50e6]]);
    expect(t.topOut.map((p) => [p.id, p.outAvg])).toEqual([[ids.edgePort, 400e6], [ids.uplink, 100e6]]);
    expect(t.topDevices.map((d) => [d.id, d.inAvg + d.outAvg])).toEqual([[ids.core, 800e6], [ids.edge, 450e6]]);
  });

  it("lists ports with errors, port changes and the alarm timeline", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = (await readJson<Body>(await analytics(request("/api/nms/analytics?hours=1")))).body;
    expect(r.errors).toEqual([expect.objectContaining({ id: ids.access, avgPerMin: 4, peakPerMin: 6 })]);
    expect(r.changes).toEqual([expect.objectContaining({ id: ids.access, operStatus: "down" })]);
    expect(r.events.map((e) => e.kind)).toEqual(["CLEARED", "OPENED"]);
  });

  it("availability per day counts the 15-minute outage", async () => {
    const t = await availabilityTrend(a.id, 3);
    expect(t.days).toHaveLength(3);
    // Two devices monitored; 15 minutes down on one (the day it fell on, even just after midnight).
    const hit = t.days.filter((d) => d.availabilityPct !== null && d.availabilityPct < 100);
    expect(hit).toHaveLength(1);
    expect(hit[0].downMinutes).toBe(15);
    expect(hit[0].worst?.id).toBe(ids.edge);
  });

  it("is part of the monitoring module", async () => {
    await prisma.organization.update({ where: { id: b.id }, data: { modules: ["core"] } });
    clearModuleCache(b.id);
    await signInAs(b.users.NOC_ENGINEER);
    expect((await analytics(request("/api/nms/analytics")))!.status).toBe(404);
  });
});
