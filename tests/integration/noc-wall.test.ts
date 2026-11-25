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
    expect(r.body.onts).toEqual({ online: 2, offline: 1, weak: 1, total: 3 }); // REMOVED ONTs are not counted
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
    const list = await readJson<{ notes: Array<{ body: string; by: string }> }>(await handoverList(request("/api/nms/handover")));
    expect(list.body.notes.map((n) => n.body)).toEqual(["Core-1 PSU replaced; watch temperature overnight."]);
    const w = await readJson<Wall>(await wall());
    expect(w.body.notes[0]).toMatchObject({ body: "Core-1 PSU replaced; watch temperature overnight.", by: a.users.NOC_ENGINEER.name });
  });
});

describe("wall displays (TV links)", () => {
  const ctx = (token: string) => ({ params: Promise.resolve({ token }) });
  it("administrators create a link that shows the wall without signing in, until withdrawn", async () => {
    const { GET: listDisplays, POST: createDisplay } = await import("@/app/api/nms/wall/displays/route");
    const { DELETE: revoke } = await import("@/app/api/nms/wall/displays/[id]/route");
    const { GET: tv } = await import("@/app/api/wall-display/[token]/route");
    const { signOut } = await import("./helpers");

    await signInAs(a.users.NOC_ENGINEER);
    expect((await createDisplay(request("/x", { body: { name: "NOC room TV" } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    const made = await readJson<{ id: string; path: string }>(await createDisplay(request("/x", { body: { name: "NOC room TV" } })));
    expect(made.status).toBe(201);
    const token = made.body.path.replace("/wall/", "");
    expect(await prisma.nmsWallDisplay.count({ where: { tokenHash: token } })).toBe(0); // only the hash is stored

    signOut();
    const shown = await readJson<Wall & { organization: string }>(await tv(request(`/api/wall-display/${token}`), ctx(token)));
    expect(shown.status).toBe(200);
    expect(shown.body.alarmCounts.CRITICAL).toBe(1);
    expect(shown.body.organization).toContain("Wall A");
    expect((await tv(request("/x"), ctx("not-a-real-token-at-all-123")))!.status).toBe(404);

    await signInAs(a.users.ORG_ADMIN);
    const list = await readJson<Array<{ id: string; lastSeenAt: string | null }>>(await listDisplays());
    expect(list.body).toHaveLength(1);
    expect(list.body[0].lastSeenAt).not.toBeNull();
    expect((await revoke(request("/x", { method: "DELETE" }), { params: Promise.resolve({ id: made.body.id }) }))!.status).toBe(200);
    signOut();
    expect((await tv(request("/x"), ctx(token)))!.status).toBe(404);
  });

  it("stops when the organization loses monitoring", async () => {
    const { POST: createDisplay } = await import("@/app/api/nms/wall/displays/route");
    const { GET: tv } = await import("@/app/api/wall-display/[token]/route");
    await signInAs(a.users.ORG_ADMIN);
    const token = (await readJson<{ path: string }>(await createDisplay(request("/x", { body: { name: "Lobby" } })))).body.path.replace("/wall/", "");
    await prisma.organization.update({ where: { id: a.id }, data: { modules: ["core", "network"] } });
    clearModuleCache(a.id);
    expect((await tv(request("/x"), ctx(token)))!.status).toBe(404);
    await prisma.organization.update({ where: { id: a.id }, data: { modules: { set: ["core", "network", "inventory", "incidents", "monitoring", "subscribers", "chat", "kpi", "insights", "integrations"] } } });
    clearModuleCache(a.id);
  });
});
