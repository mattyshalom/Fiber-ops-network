import { beforeAll, describe, expect, it } from "vitest";
import { HOLD_MS, syncIpamAlarms } from "@/lib/ipam/alarms";
import { prisma } from "@/lib/prisma";
import { createOrg } from "./helpers";

/** IP conflicts and full router pools as NOC alarms (2026-12-01). */
let a: Awaited<ReturnType<typeof createOrg>>;
let router = "";
const t0 = new Date(Date.now() + 60_000);
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const alarms = () => prisma.nmsAlarm.findMany({ where: { organizationId: a.id, type: { in: ["IP_CONFLICT", "IP_POOL_FULL"] } }, orderBy: { type: "asc" } });

beforeAll(async () => {
  a = await createOrg("IP alarms");
  router = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `CORE-${a.tag}`, kind: "ROUTER", vendor: "MikroTik", managementIp: "10.253.7.1", state: "UP" } })).id;
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Home", downloadKbps: 10000, uploadKbps: 10000, priceKobo: 1_000_000 } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `IA-${a.tag}`, name: "Ada Obi" } });
  const bayo = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `IB-${a.tag}`, name: "Bayo Ade" } });
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `ada-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", accessType: "STATIC", staticIp: "10.30.0.12" } });
  // Two subscriptions recorded with one static IP: a records problem, not tied to any router: no alarm.
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: bayo.id, planId: plan.id, username: `bayo-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", accessType: "STATIC", staticIp: "10.30.9.9" } });
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `ada2-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", accessType: "STATIC", staticIp: "10.30.9.9" } });
  // DHCP gave Ada's fixed address to a TV; the router's only pool is full.
  await prisma.ipObservation.create({ data: { organizationId: a.id, deviceId: router, source: "DHCP", address: "10.30.0.12", family: 4, mac: "AA:BB:CC:00:00:12", hostName: "tv", detail: { status: "bound", dynamic: true, server: "lan" }, lastSeenAt: t0 } });
  await prisma.ipRouterPool.create({ data: { organizationId: a.id, deviceId: router, name: "lan", ranges: "10.30.0.10-10.30.0.19", size: 10, used: 10 } });
});

describe("IP alarms", () => {
  it("wait 30 minutes, then open one alarm per type on the router; records-only problems raise none", async () => {
    expect(await syncIpamAlarms(a.id, at(0))).toMatchObject({ alarming: 0, changes: 0 });
    expect(await alarms()).toEqual([]);
    expect(await syncIpamAlarms(a.id, at(HOLD_MS / 60_000))).toMatchObject({ alarming: 2, changes: 2 });
    const open = await alarms();
    expect(open.map((x) => [x.type, x.severity, x.state, x.deviceId])).toEqual([["IP_CONFLICT", "MAJOR", "OPEN", router], ["IP_POOL_FULL", "MAJOR", "OPEN", router]]);
    expect(open[0].title).toBe(`CORE-${a.tag}: 1 IP address conflict`);
    expect(open[0].detail).toMatch(/10\.30\.0\.12 is fixed for IA-.* but DHCP gave it to tv · AA:BB:CC:00:00:12/);
    expect(open[0].detail).not.toContain("10.30.9.9");
    expect(open[1].title).toBe(`CORE-${a.tag}: 1 address pool full`);
    expect(await prisma.nmsAlarmEvent.count({ where: { alarmId: { in: open.map((x) => x.id) }, kind: "OPENED" } })).toBe(2);
  });

  it("stays as it is while nothing changes; an acknowledged alarm keeps its acknowledgement when its list changes", async () => {
    expect(await syncIpamAlarms(a.id, at(36))).toMatchObject({ changes: 0 });
    const pool = (await alarms())[1];
    await prisma.nmsAlarm.update({ where: { id: pool.id }, data: { state: "ACKNOWLEDGED", acknowledgedAt: at(37) } });
    await prisma.ipRouterPool.updateMany({ where: { deviceId: router }, data: { used: 9 } }); // 90 %: nearly full
    expect(await syncIpamAlarms(a.id, at(42))).toMatchObject({ changes: 1 });
    expect(await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: pool.id } })).toMatchObject({ state: "ACKNOWLEDGED", severity: "WARNING", title: `CORE-${a.tag}: 1 address pool nearly full` });
  });

  it("clears by itself when the problem is gone", async () => {
    await prisma.ipObservation.deleteMany({ where: { deviceId: router, source: "DHCP" } });
    await prisma.ipRouterPool.updateMany({ where: { deviceId: router }, data: { used: 3 } });
    expect(await syncIpamAlarms(a.id, at(48))).toMatchObject({ alarming: 0, changes: 2 });
    expect((await alarms()).map((x) => [x.type, x.state])).toEqual([["IP_CONFLICT", "CLEARED"], ["IP_POOL_FULL", "CLEARED"]]);
    expect(await prisma.nmsAlarmEvent.count({ where: { alarm: { organizationId: a.id, type: "IP_CONFLICT" }, kind: "CLEARED" } })).toBe(1);
  });
});
