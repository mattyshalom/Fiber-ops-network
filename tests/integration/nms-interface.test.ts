import { beforeAll, describe, expect, it } from "vitest";
import { GET as summaryRoute } from "@/app/api/nms/interfaces/[id]/summary/route";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** The interface page: availability, traffic figures and events for one port (docs/p7-nms.md §24). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const now = Date.now();
const H = 3_600_000;

type Summary = {
  availability: Array<{ key: string; hours: number; summary: { availabilityPct: number | null; outages: number; unplannedMs: number; plannedMs: number; monitoredMs: number } }>;
  traffic: { avgOutBps: number; avgInBps: number; p95OutBps: number; bytesOut: number; p95Pct: number } | null;
  events: Array<{ kind: string; type: string }>;
};

beforeAll(async () => {
  a = await createOrg("Port page A");
  b = await createOrg("Port page B");
  const device = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "core-1", kind: "ROUTER", managementIp: "10.45.0.1", pollIntervalSec: 60, createdAt: new Date(now - 72 * H) } });
  const port = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: device.id, ifIndex: 1, name: "sfp-sfpplus1", speedMbps: 100, adminStatus: "up", operStatus: "up", monitored: true } });
  const quiet = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: device.id, ifIndex: 2, name: "ether2", speedMbps: 1000, adminStatus: "up", operStatus: "up" } });
  Object.assign(ids, { device: device.id, port: port.id, quiet: quiet.id });

  // The port was down for 1 hour, 10 hours ago.
  const down = await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: device.id, interfaceId: port.id, type: "INTERFACE_DOWN", severity: "MAJOR", state: "CLEARED", title: "sfp-sfpplus1 on core-1 is down", openedAt: new Date(now - 10 * H), clearedAt: new Date(now - 9 * H) } });
  await prisma.nmsAlarmEvent.createMany({ data: [
    { organizationId: a.id, alarmId: down.id, kind: "OPENED", at: new Date(now - 10 * H) },
    { organizationId: a.id, alarmId: down.id, kind: "CLEARED", at: new Date(now - 9 * H) },
  ] });
  // The whole device was down for 2 hours two days ago, inside a maintenance window: planned.
  const reboot = await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: device.id, type: "DEVICE_DOWN", severity: "CRITICAL", state: "CLEARED", title: "core-1 is down", openedAt: new Date(now - 48 * H), clearedAt: new Date(now - 46 * H) } });
  await prisma.nmsAlarmEvent.createMany({ data: [
    { organizationId: a.id, alarmId: reboot.id, kind: "OPENED", at: new Date(now - 48 * H) },
    { organizationId: a.id, alarmId: reboot.id, kind: "CLEARED", at: new Date(now - 46 * H) },
  ] });
  await prisma.nmsMaintenanceWindow.create({ data: { organizationId: a.id, deviceId: device.id, startsAt: new Date(now - 49 * H), endsAt: new Date(now - 45 * H), reason: "Software upgrade" } });

  // The last hour: one reading a minute, 40 Mb/s out, 8 Mb/s in.
  const samples = [];
  for (let m = 1; m <= 60; m++) {
    const at = new Date(now - m * 60_000 + 1000);
    samples.push({ organizationId: a.id, deviceId: device.id, interfaceId: port.id, metric: "outBps", value: 40e6, at }, { organizationId: a.id, deviceId: device.id, interfaceId: port.id, metric: "inBps", value: 8e6, at });
  }
  await prisma.nmsSample.createMany({ data: samples });
});

const summary = (id: string, hours = 24) => summaryRoute(request(`/api/nms/interfaces/${id}/summary?hours=${hours}`), params({ id }));

describe("interface page", () => {
  it("counts the port's own outage and leaves out planned maintenance", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = await readJson<Summary>(await summary(ids.port, 1));
    expect(res.status).toBe(200);
    const [day, week, month] = res.body.availability;
    expect(day).toMatchObject({ key: "day", summary: { outages: 1, unplannedMs: H } });
    expect(day.summary.availabilityPct).toBeCloseTo((23 / 24) * 100, 2);
    // Over 7 days: monitored only since the device was added (72 h); the device outage was planned.
    expect(week.summary.monitoredMs).toBeCloseTo(72 * H, -4);
    expect(week.summary).toMatchObject({ outages: 1, unplannedMs: H, plannedMs: 2 * H });
    expect(month.summary.availabilityPct).toBeCloseTo((71 / 72) * 100, 2);
  });

  it("gives the range's traffic figures and the port's events", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = await readJson<Summary>(await summary(ids.port, 1));
    expect(res.body.traffic).toMatchObject({ avgOutBps: 40e6, avgInBps: 8e6, p95OutBps: 40e6, p95Pct: 40 });
    // 60 one-minute readings: one hour of 40 Mb/s, about 18 GB, not more.
    expect(res.body.traffic!.bytesOut).toBeGreaterThan(17.5e9);
    expect(res.body.traffic!.bytesOut).toBeLessThanOrEqual(18e9);
    expect(res.body.events.map((e) => `${e.type}:${e.kind}`)).toEqual(["INTERFACE_DOWN:CLEARED", "INTERFACE_DOWN:OPENED"]);
  });

  it("has no traffic figures for a port without history", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = await readJson<Summary>(await summary(ids.quiet));
    expect(res.body.traffic).toBeNull();
    expect(res.body.events).toEqual([]);
    expect(res.body.availability[0].summary.outages).toBe(0);
  });

  it("is not visible to another organization", async () => {
    await signInAs(b.users.ORG_ADMIN);
    expect((await summary(ids.port))!.status).toBe(404);
    expect((await summaryRoute(request("/x"), params({ id: "not-a-uuid" })))!.status).toBe(404);
  });
});
