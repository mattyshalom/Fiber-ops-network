import { beforeAll, describe, expect, it } from "vitest";
import { GET as handoverList, POST as handover } from "@/app/api/nms/handover/route";
import { GET as wall } from "@/app/api/nms/wall/route";
import { clearModuleCache } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** NOC wall and shift handover (docs/p11-modules.md §8, slice M4). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;

type Wall = {
  deviceCounts: Record<string, number>; alarmCounts: Record<string, number>; onts: { online: number; offline: number; weak: number };
  alarms: Array<{ title: string; severity: string; device: string }>; notUp: Array<{ name: string }>;
  pons: Array<{ olt: string; pon: string; online: number; offline: number; weak: number }>;
  busiest: Array<{ name: string; pct: number }>; notes: Array<{ body: string; by: string }>;
};

beforeAll(async () => {
  a = await createOrg("Wall A");
  b = await createOrg("Wall B");
  const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "OLT-Alagbole", kind: "OLT", managementIp: "10.1.1.1", state: "UP" } });
  const core = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "core-1", kind: "ROUTER", managementIp: "10.1.1.2", state: "DOWN" } });
  await prisma.nmsDevice.create({ data: { organizationId: b.id, name: "other-org", kind: "ROUTER", managementIp: "10.1.1.3", state: "DOWN" } });
  await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: olt.id, ifIndex: 4194312192, name: "GPON 0/1/0", operStatus: "up", adminStatus: "up" } });
  await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: core.id, ifIndex: 1, name: "sfp-uplink", operStatus: "up", adminStatus: "up", monitored: true, speedMbps: 1000, inBps: 850e6, outBps: 100e6 } });
  await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: core.id, ifIndex: 2, name: "ether2", operStatus: "up", adminStatus: "up", monitored: true, speedMbps: 1000, inBps: 100e6, outBps: 50e6 } });
  const ont = (ontId: number, status: string, rxDbm: number | null) => ({ organizationId: a.id, deviceId: olt.id, ponIfIndex: 4194312192, ontId, status, rxDbm });
  await prisma.nmsOnt.createMany({ data: [ont(1, "ONLINE", -20), ont(2, "ONLINE", -28.5), ont(3, "OFFLINE", null), ont(4, "REMOVED", null)] });
  await prisma.nmsAlarm.createMany({ data: [
    { organizationId: a.id, deviceId: core.id, type: "DEVICE_DOWN", severity: "CRITICAL", state: "OPEN", title: "core-1 is down" },
    { organizationId: a.id, deviceId: olt.id, type: "PON_LOS", severity: "MAJOR", state: "OPEN", title: "PON 0/1/0 lost light" },
    { organizationId: a.id, deviceId: olt.id, type: "DEVICE_DOWN", severity: "CRITICAL", state: "OPEN", title: "held back", suppressedReason: "MAINTENANCE" },
  ] });
});

describe("NOC wall", () => {
  it("shows this organization's alarms, devices, PON health and busiest ports", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Wall>(await wall());
    expect(r.status).toBe(200);
    expect(r.body.alarmCounts).toMatchObject({ CRITICAL: 1, MAJOR: 1 });
    expect(r.body.alarms.map((x) => x.title)).toEqual(["core-1 is down", "PON 0/1/0 lost light"]);
    expect(r.body.notUp.map((d) => d.name)).toEqual(["core-1"]);
    expect(r.body.onts).toEqual({ online: 2, offline: 1, weak: 1 });
    expect(r.body.pons).toEqual([{ olt: "OLT-Alagbole", pon: "GPON 0/1/0", online: 2, offline: 1, weak: 1 }]);
    expect(r.body.busiest.map((p) => [p.name, p.pct])).toEqual([["sfp-uplink", 85], ["ether2", 10]]);
  });

  it("is part of the monitoring module", async () => {
    await prisma.organization.update({ where: { id: b.id }, data: { modules: ["core", "network"] } });
    clearModuleCache(b.id);
    await signInAs(b.users.NOC_ENGINEER);
    expect((await wall())!.status).toBe(404);
  });
});

describe("shift handover", () => {
  it("NOC engineers and administrators write notes; everyone with monitoring reads them", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await handover(request("/x", { body: { body: "Core-1 PSU replaced; watch temperature overnight." } })))!.status).toBe(201);
    expect((await handover(request("/x", { body: { body: "x" } })))!.status).toBe(400);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await handover(request("/x", { body: { body: "Not allowed here" } })))!.status).toBe(403);
    const list = await readJson<Array<{ body: string; by: string }>>(await handoverList());
    expect(list.body.map((n) => n.body)).toEqual(["Core-1 PSU replaced; watch temperature overnight."]);
    const w = await readJson<Wall>(await wall());
    expect(w.body.notes[0]).toMatchObject({ body: "Core-1 PSU replaced; watch temperature overnight.", by: a.users.NOC_ENGINEER.name });
  });
});
