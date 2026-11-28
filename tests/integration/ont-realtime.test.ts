import { describe, expect, it } from "vitest";
import { POST as refresh } from "@/app/api/nms/devices/[id]/onts/route";
import { matchOnts, ontIntervals } from "@/lib/nms/onts";
import { prisma } from "@/lib/prisma";
import { createOrg, params, request, signInAs } from "./helpers";

/** Closer to real time with the OLT: faster reads on small OLTs, Refresh now, automatic matching by account number. */
describe("OLT reads and automatic matching", () => {
  it("reads small OLTs every minute / 10 min / 15 min, large ones on the defaults", () => {
    expect(ontIntervals(36)).toEqual({ status: 60_000, light: 600_000, config: 900_000 });
    expect(ontIntervals(3300)).toEqual({ status: 300_000, light: 1_800_000, config: 21_600_000 });
  });

  it("Refresh now makes every read due at once (NOC and administrators)", async () => {
    const a = await createOrg("ONT refresh");
    const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "olt", kind: "OLT", managementIp: "10.88.0.1" } });
    await prisma.nmsWorkerState.createMany({ data: ["status", "light", "config"].map((k) => ({ key: `ont.${k}.${olt.id}`, value: new Date().toISOString() })) });
    await signInAs(a.users.ENGINEER);
    expect((await refresh(request("/x", { body: {} }), params({ id: olt.id })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await refresh(request("/x", { body: {} }), params({ id: olt.id })))!.status).toBe(200);
    const rows = await prisma.nmsWorkerState.findMany({ where: { key: { startsWith: "ont." , endsWith: olt.id } } });
    expect(rows.map((r) => r.value)).toEqual(["2000-01-01T00:00:00.000Z", "2000-01-01T00:00:00.000Z", "2000-01-01T00:00:00.000Z"]);
  });

  it("matches by the account number alone, in the description or the OLT's ONU name, only when it fits one customer", async () => {
    const a = await createOrg("ONT auto");
    const o = a.id;
    const [c231] = await Promise.all([
      prisma.customer.create({ data: { organizationId: o, accountRef: "IFB231-OLUWASAYO-MOSES", name: "IFB231-OLUWASAYO-MOSES" } }),
      prisma.customer.create({ data: { organizationId: o, accountRef: "IFB23", name: "IFB23-SOMEONE" } }),
    ]);
    const c240 = await prisma.customer.create({ data: { organizationId: o, accountRef: "IFB240-ADA", name: "IFB240-ADA" } });
    const olt = await prisma.nmsDevice.create({ data: { organizationId: o, name: "vsol", kind: "OLT", managementIp: "10.88.0.2" } });
    await prisma.nmsInterface.createMany({ data: [
      { organizationId: o, deviceId: olt.id, ifIndex: 4, name: "GPON0/1", adminStatus: "up", operStatus: "up" },
      { organizationId: o, deviceId: olt.id, ifIndex: 9, name: "GPON01ONU2 IFB240-ADA-ESTATE", adminStatus: "up", operStatus: "up" },
    ] });
    const byDesc = await prisma.nmsOnt.create({ data: { organizationId: o, deviceId: olt.id, ponIfIndex: 4, ontId: 1, serial: "ZTEGA0000001", description: "IFB231-OLUWASAYO-UNITY-ESTATE-2", status: "ONLINE" } });
    const byName = await prisma.nmsOnt.create({ data: { organizationId: o, deviceId: olt.id, ponIfIndex: 4, ontId: 2, serial: "ZTEGA0000002", status: "ONLINE" } });
    const none = await prisma.nmsOnt.create({ data: { organizationId: o, deviceId: olt.id, ponIfIndex: 4, ontId: 3, serial: "ZTEGA0000003", description: "ROUTER-SPARE", status: "ONLINE" } });
    expect(await matchOnts(o, olt.id)).toBe(2);
    expect((await prisma.nmsOnt.findUniqueOrThrow({ where: { id: byDesc.id } })).customerId).toBe(c231.id);
    expect((await prisma.nmsOnt.findUniqueOrThrow({ where: { id: byName.id } })).customerId).toBe(c240.id);
    expect((await prisma.nmsOnt.findUniqueOrThrow({ where: { id: none.id } })).customerId).toBeNull();
  });
});
