import { beforeAll, describe, expect, it } from "vitest";
import { GET as samples } from "@/app/api/nms/devices/[id]/samples/route";
import { GET as availability } from "@/app/api/nms/reports/availability/route";
import { rollupDays, rollupHours, runRollups } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * N6: hourly and daily summaries for long graphs, and availability reports
 * (outages from alarm timelines, maintenance counted as planned).
 */
const H = 3_600_000;
const M = 60_000;
const D = 24 * H;
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const now = new Date();
// Lagos is UTC+1 all year: local midnight three days ago, in UTC.
const localMidnight = Math.floor((now.getTime() + H) / D) * D - H - 3 * D;

async function device(organizationId: string, name: string, over: { createdAt?: Date; parentId?: string } = {}) {
  return prisma.nmsDevice.create({ data: { organizationId, name, kind: "ROUTER", managementIp: `10.66.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, snmpPort: 161 + Math.floor(Math.random() * 20000), ...over } });
}
async function alarm(deviceId: string, type: string, events: Array<[string, number]>, interfaceId: string | null = null) {
  const row = await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId, interfaceId, type, severity: "CRITICAL", state: "CLEARED", title: `${type} test`, openedAt: new Date(events[0][1]), clearedAt: new Date(events[events.length - 1][1]) } });
  await prisma.nmsAlarmEvent.createMany({ data: events.map(([kind, t]) => ({ organizationId: a.id, alarmId: row.id, kind, at: new Date(t) })) });
}

beforeAll(async () => {
  a = await createOrg("Reports A");
  b = await createOrg("Reports B");
  const core = await device(a.id, "core-r", { createdAt: new Date(now.getTime() - 40 * D) });
  const edge = await device(a.id, "edge-r", { createdAt: new Date(now.getTime() - 40 * D), parentId: core.id });
  const late = await device(a.id, "late-r", { createdAt: new Date(now.getTime() - 10 * D) });
  const port = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: edge.id, ifIndex: 1, name: "sfp-sfpplus1", alias: "Uplink", adminStatus: "up", operStatus: "up", monitored: true } });
  Object.assign(ids, { core: core.id, edge: edge.id, late: late.id, port: port.id });
  await device(b.id, "other-org");

  // Samples straddling a local midnight: 23:30 (40, 60) and 00:10, 00:40 (100, 200, 300) local time.
  const s = (minutesFromMidnight: number, value: number, metric = "cpuPct", interfaceId: string | null = null) => ({ organizationId: a.id, deviceId: edge.id, interfaceId, metric, value, at: new Date(localMidnight + minutesFromMidnight * M) });
  await prisma.nmsSample.createMany({ data: [s(-30, 40), s(-25, 60), s(10, 100), s(40, 200), s(45, 300), s(10, -6.1, "rxDbm", port.id), s(20, -9.9, "rxDbm", port.id)] });

  // Edge: down 10:00–11:00 five days ago (20 min of it inside maintenance on core with everything
  // downstream), then down again 12:00–12:30 (the alarm reopened). Port: down 30 min three days ago.
  const fiveDaysAgo = Math.floor((now.getTime() - 5 * D) / D) * D;
  await alarm(edge.id, "DEVICE_DOWN", [["OPENED", fiveDaysAgo + 10 * H], ["CLEARED", fiveDaysAgo + 11 * H], ["REOPENED", fiveDaysAgo + 12 * H], ["CLEARED", fiveDaysAgo + 12 * H + 30 * M]]);
  await prisma.nmsMaintenanceWindow.create({ data: { organizationId: a.id, deviceId: core.id, includeDownstream: true, startsAt: new Date(fiveDaysAgo + 9 * H + 30 * M), endsAt: new Date(fiveDaysAgo + 10 * H + 20 * M), reason: "Fibre splice" } });
  const threeDaysAgo = Math.floor((now.getTime() - 3 * D) / D) * D;
  await alarm(edge.id, "INTERFACE_DOWN", [["OPENED", threeDaysAgo + 8 * H], ["CLEARED", threeDaysAgo + 8 * H + 30 * M]], port.id);
  // Outside the 30-day window: ignored.
  await alarm(core.id, "DEVICE_DOWN", [["OPENED", now.getTime() - 35 * D], ["CLEARED", now.getTime() - 35 * D + H]]);
});

describe("hourly and daily summaries", () => {
  it("summarises hours, and days at local midnight with a weighted average", async () => {
    const from = new Date(localMidnight - 2 * H);
    await rollupHours(from, new Date(localMidnight + 2 * H));
    await rollupDays(new Date(localMidnight - D), new Date(localMidnight + 2 * H), "Africa/Lagos");
    const rows = await prisma.nmsSampleRollup.findMany({ where: { deviceId: ids.edge, metric: "cpuPct" }, orderBy: [{ grain: "asc" }, { at: "asc" }], select: { grain: true, at: true, avg: true, min: true, max: true, count: true } });
    expect(rows).toEqual([
      { grain: "DAY", at: new Date(localMidnight - D), avg: 50, min: 40, max: 60, count: 2 },
      { grain: "DAY", at: new Date(localMidnight), avg: 200, min: 100, max: 300, count: 3 },
      { grain: "HOUR", at: new Date(localMidnight - H), avg: 50, min: 40, max: 60, count: 2 },
      { grain: "HOUR", at: new Date(localMidnight), avg: 200, min: 100, max: 300, count: 3 },
    ]);
    // Port metrics keep their interface; running again changes nothing.
    await rollupHours(from, new Date(localMidnight + 2 * H));
    expect(await prisma.nmsSampleRollup.count({ where: { deviceId: ids.edge, metric: "cpuPct" } })).toBe(4);
    expect(await prisma.nmsSampleRollup.findFirst({ where: { interfaceId: ids.port, metric: "rxDbm", grain: "HOUR" }, select: { min: true, max: true, interfaceKey: true } })).toEqual({ min: -9.9, max: -6.1, interfaceKey: ids.port });
  });

  it("the poller's pass starts from where it left off", async () => {
    await prisma.nmsWorkerState.deleteMany({ where: { key: { in: ["rollup.hour", "rollup.day"] } } });
    const first = await runRollups(now, "Africa/Lagos");
    expect(first.hours).toBeGreaterThanOrEqual(0);
    const positions = await prisma.nmsWorkerState.findMany({ where: { key: { in: ["rollup.hour", "rollup.day"] } }, orderBy: { key: "asc" } });
    expect(positions.map((p) => p.key)).toEqual(["rollup.day", "rollup.hour"]);
    // Day position is a local midnight (23:00 UTC in Lagos); hour position is a whole hour.
    expect(new Date(positions[0].value).getUTCHours()).toBe(23);
    expect(new Date(positions[1].value).getUTCMinutes()).toBe(0);
  });

  it("long graphs read the summaries", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const week = await readJson<{ source: string; points: Array<{ avg: number; min: number }>; stats: { min: number; max: number } }>(await samples(request(`/api/nms/devices/${ids.edge}/samples?metric=cpuPct&hours=168`), params({ id: ids.edge })));
    expect(week.body.source).toBe("HOUR");
    expect(week.body.stats).toMatchObject({ min: 40, max: 300 });
    const year = await readJson<{ source: string; points: unknown[] }>(await samples(request(`/api/nms/devices/${ids.edge}/samples?metric=cpuPct&hours=8760`), params({ id: ids.edge })));
    expect(year.body.source).toBe("DAY");
    expect(year.body.points.length).toBeGreaterThanOrEqual(1);
    const light = await readJson<{ stats: { min: number } }>(await samples(request(`/api/nms/devices/${ids.edge}/samples?metric=rxDbm&interfaceId=${ids.port}&hours=168`), params({ id: ids.edge })));
    expect(light.body.stats.min).toBe(-9.9);
    expect((await samples(request(`/api/nms/devices/${ids.edge}/samples?metric=cpuPct&hours=99999`), params({ id: ids.edge })))!.status).toBe(400);
  });
});

describe("availability report", () => {
  type Report = { targetPct: number; overall: { availabilityPct: number; unplannedMs: number; outages: number }; devices: Array<{ name: string; monitoredFrom: string; summary: { availabilityPct: number; unplannedMs: number; plannedMs: number; outages: number; longestMs: number } }>; ports: Array<{ name: string; deviceName: string; summary: { unplannedMs: number; plannedMs: number; outages: number } }> };

  it("counts unplanned downtime, keeps maintenance apart, and includes ports", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const res = await readJson<Report>(await availability(request("/api/nms/reports/availability?days=30")));
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.devices.map((d) => [d.name, d]));
    expect(byName["edge-r"].summary).toMatchObject({ unplannedMs: 70 * M, plannedMs: 20 * M, outages: 2, longestMs: 40 * M });
    expect(byName["edge-r"].summary.availabilityPct).toBeCloseTo(100 - (70 / (30 * 24 * 60)) * 100, 3);
    expect(byName["core-r"].summary).toMatchObject({ unplannedMs: 0, availabilityPct: 100 });
    expect(new Date(byName["late-r"].monitoredFrom).getTime()).toBeGreaterThan(now.getTime() - 11 * D);
    expect(res.body.devices[0].name).toBe("edge-r"); // worst first
    expect(res.body.devices.some((d) => d.name === "other-org")).toBe(false);
    // The port: its own 30 min, plus the 70 unplanned minutes its device was down.
    expect(res.body.ports).toEqual([expect.objectContaining({ name: "sfp-sfpplus1", deviceName: "edge-r", summary: expect.objectContaining({ unplannedMs: 100 * M, plannedMs: 20 * M, outages: 3 }) })]);
    expect(res.body.overall.outages).toBe(2);
    expect(res.body.targetPct).toBe(99.9);
  });

  it("downloads as CSV and refuses bad periods", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = (await availability(request("/api/nms/reports/availability?days=30&format=csv")))!;
    expect(res.headers.get("content-disposition")).toContain("fiberops-availability-last-30-days.csv");
    const lines = (await res.text()).replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toContain("Availability % (excl. planned)");
    expect(lines.find((l) => l.startsWith("Device,edge-r"))).toContain(",70,20,2,40,");
    expect(lines.some((l) => l.startsWith("Port,edge-r,sfp-sfpplus1 (Uplink)"))).toBe(true);
    expect((await availability(request("/api/nms/reports/availability?days=0")))!.status).toBe(400);
    expect((await availability(request("/api/nms/reports/availability?period=2099-01")))!.status).toBe(400);
    expect((await availability(request(`/api/nms/reports/availability?period=${now.toISOString().slice(0, 7)}`)))!.status).toBe(200);
  });
});
