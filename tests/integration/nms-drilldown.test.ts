import { beforeAll, describe, expect, it } from "vitest";
import { GET as availability } from "@/app/api/nms/devices/[id]/availability/route";
import { GET as wall } from "@/app/api/nms/wall/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Drill-down: device availability history and links from the wall (docs/p12-noc.md N4). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000);
type Avail = { windows: Array<{ key: string; summary: { availabilityPct: number | null; outages: number; unplannedMs: number } }>; outages: Array<{ minutes: number; to: string | null }> };

beforeAll(async () => {
  a = await createOrg("Drill-down");
  b = await createOrg("Drill-down other");
  ids.dev = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `pe-${a.tag}`, kind: "ROUTER", managementIp: "10.41.0.1", state: "UP", createdAt: minsAgo(10 * 1440) } })).id;
  ids.port = (await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: ids.dev, ifIndex: 1, name: "sfp1", adminStatus: "up", operStatus: "up", monitored: true, speedMbps: 1000, inBps: 500e6, outBps: 1e6 } })).id;
  ids.other = (await prisma.nmsDevice.create({ data: { organizationId: b.id, name: `x-${b.tag}`, kind: "ROUTER", managementIp: "10.41.0.2" } })).id;
  // Down for 60 minutes three days ago, and down now for the last 30 minutes.
  const past = await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: ids.dev, type: "DEVICE_DOWN", severity: "CRITICAL", state: "CLEARED", title: "pe is down", openedAt: minsAgo(3 * 1440), clearedAt: minsAgo(3 * 1440 - 60) } });
  const now = await prisma.nmsAlarm.create({ data: { organizationId: a.id, deviceId: ids.dev, interfaceId: null, type: "DEVICE_DOWN", severity: "CRITICAL", state: "OPEN", title: "pe is down again", openedAt: minsAgo(30) } });
  await prisma.nmsAlarmEvent.createMany({ data: [
    { organizationId: a.id, alarmId: past.id, kind: "OPENED", at: minsAgo(3 * 1440) },
    { organizationId: a.id, alarmId: past.id, kind: "CLEARED", at: minsAgo(3 * 1440 - 60) },
    { organizationId: a.id, alarmId: now.id, kind: "OPENED", at: minsAgo(30) },
  ] });
});

describe("device availability", () => {
  it("24 hours, 7 and 30 days, counting an open outage up to now", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Avail>(await availability(request("/x"), { params: Promise.resolve({ id: ids.dev }) }));
    expect(r.status).toBe(200);
    const [day, week, month] = r.body.windows;
    expect(day.summary.outages).toBe(1);
    expect(Math.round(day.summary.unplannedMs / 60_000)).toBe(30);
    expect(day.summary.availabilityPct).toBeCloseTo(100 - (30 / 1440) * 100, 2);
    expect(week.summary.outages).toBe(2);
    expect(Math.round(week.summary.unplannedMs / 60_000)).toBe(90);
    expect(month.summary.outages).toBe(2); // monitored for 10 days only
    expect(r.body.outages.map((o) => [o.minutes, o.to === null])).toEqual([[30, true], [60, false]]);
  });

  it("only for this organization's devices", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await availability(request("/x"), { params: Promise.resolve({ id: ids.other }) }))!.status).toBe(404);
  });
});

describe("wall links", () => {
  it("alarms and busiest ports carry their device (and port) so the wall can open them", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ alarms: Array<{ deviceId: string; interfaceId: string | null }>; busiest: Array<{ id: string; deviceId: string }> }>(await wall());
    expect(r.body.alarms[0]).toMatchObject({ deviceId: ids.dev, interfaceId: null });
    expect(r.body.busiest[0]).toMatchObject({ id: ids.port, deviceId: ids.dev });
  });
});
