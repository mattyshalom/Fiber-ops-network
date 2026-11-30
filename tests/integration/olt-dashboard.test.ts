import { beforeAll, describe, expect, it } from "vitest";
import snmp from "net-snmp";
import { GET as fleetGet } from "@/app/api/nms/olts/route";
import { GET as samplesGet } from "@/app/api/nms/devices/[id]/samples/route";
import { ENTITY_COLUMNS as E, SENSOR_COLUMNS as SC, readOltHardware } from "@/lib/nms/olt-dashboard";
import { VSOL_ONT } from "@/lib/nms/olt-vsol";
import { readStatus, VSOL_PROFILE } from "@/lib/nms/onts";
import type { Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs, signOut } from "./helpers";

/** T4: the OLT dashboard, from a fake VSOL OLT (reads only; docs/p13-operations-platform-plan.md). */
type Row = { oid: string; type: number; value: unknown };
let table: Row[] = [];
const S = snmp.ObjectType.OctetString; const I = snmp.ObjectType.Integer;
const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
const fake = {
  getBulk(oids: string[], _n: number, max: number, cb: (e: Error | null, vb?: unknown[]) => void) {
    const next = table.filter((r) => cmp(r.oid, oids[0]) > 0).slice(0, max);
    setImmediate(() => cb(null, [next.length ? next : [{ oid: oids[0], type: snmp.ObjectType.EndOfMibView, value: null }]]));
  },
  close() {},
} as unknown as Session;
const sorted = (rows: Row[]) => rows.sort((x, y) => cmp(x.oid, y.oid));
const ENT = "1.3.6.1.2.1.47.1.1.1.1"; const SEN = "1.3.6.1.2.1.99.1.1.1";

type Fleet = { olts: Array<{ id: string; name: string; counts: Record<string, number>; ponPorts: number; ponPortsInUse: number; temperatureC: number | null; hardware: { supported: boolean; items: Array<{ kind: string; name: string; serial: string | null }>; ports: number } | null }>;
  totals: Record<string, number> | null; pons: Array<{ name: string; total: number; capacity: number; used: number; los: number; online: number; averageRx: number | null }>;
  weak: Array<{ serial: string; rxDbm: number; customer: { name: string | null } | null }>; offline: Array<{ serial: string; cause: string | null }> };

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
let d: { id: string; organizationId: string; name: string; managementIp: string; snmpPort: number; snmpCredentials: string };

beforeAll(async () => {
  a = await createOrg("OLT dash A");
  b = await createOrg("OLT dash B");
  const dev = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `VSOL-${a.tag}`, kind: "OLT", vendor: "Vsol", model: "V1600GS", managementIp: "10.253.1.2", state: "UP" } });
  await prisma.nmsInterface.createMany({ data: [
    { organizationId: a.id, deviceId: dev.id, ifIndex: 4, name: "GPON0/1", adminStatus: "up", operStatus: "up" },
    { organizationId: a.id, deviceId: dev.id, ifIndex: 5, name: "GPON0/2", adminStatus: "up", operStatus: "up" },
  ] });
  d = { id: dev.id, organizationId: a.id, name: dev.name, managementIp: "x", snmpPort: 161, snmpCredentials: "x" };
  // PON 1: three ONUs (one lost signal); PON 2: one, powered off at the customer.
  const status = (pon: number, ont: number, st: number, why = "N/A") => [
    { oid: `${VSOL_ONT.runStatus}.${pon}.${ont}`, type: I, value: st }, { oid: `${VSOL_ONT.lastDownReason}.${pon}.${ont}`, type: S, value: Buffer.from(why) }];
  table = sorted([...status(1, 1, 1), ...status(1, 2, 1), ...status(1, 3, 2, "Onu Los"), ...status(2, 1, 2, "Power Off")]);
  await readStatus(d, fake, VSOL_PROFILE);
  const cust = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `OD-${a.tag}`, name: "Weak Light Customer" } });
  await prisma.nmsOnt.updateMany({ where: { deviceId: d.id, ponIfIndex: 4, ontId: 1 }, data: { serial: "VSOL00000001", rxDbm: -20.5 } });
  await prisma.nmsOnt.updateMany({ where: { deviceId: d.id, ponIfIndex: 4, ontId: 2 }, data: { serial: "VSOL00000002", rxDbm: -28.4, customerId: cust.id } });
  await prisma.nmsOnt.updateMany({ where: { deviceId: d.id, ponIfIndex: 4, ontId: 3 }, data: { serial: "VSOL00000003" } });
});

const fleet = async () => (await readJson<Fleet>(await fleetGet())).body;

describe("OLT dashboard (reads only)", () => {
  it("adds up ONUs per OLT and PON port, with port use against the GPON limit", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const f = await fleet();
    expect(f.totals).toMatchObject({ olts: 1, up: 1, onts: 4, online: 2, offline: 2, los: 1, dyingGasp: 1, weak: 1, critical: 1, matched: 1 });
    expect(f.olts[0]).toMatchObject({ name: d.name, ponPorts: 2, ponPortsInUse: 2, temperatureC: null, hardware: null });
    // Lost signal first: the port with a fibre problem leads.
    expect(f.pons[0]).toMatchObject({ name: "GPON0/1", total: 3, online: 2, los: 1, capacity: 128, used: 2, averageRx: -24.45 });
    expect(f.weak).toEqual([expect.objectContaining({ serial: "VSOL00000002", rxDbm: -28.4, customer: expect.objectContaining({ name: "Weak Light Customer" }) })]);
    expect(f.offline.map((o) => o.cause).sort()).toEqual(["DYING_GASP", "LOS"]);
  });

  it("field engineers see the account, not the customer's name", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await fleet()).weak[0].customer).toMatchObject({ name: null });
  });

  it("another organization sees none of it", async () => {
    await signInAs(b.users.ORG_ADMIN);
    expect(await fleet()).toMatchObject({ olts: [], totals: null, pons: [] });
  });

  it("each complete status read keeps the counts as history graphs", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const get = async (metric: string, interfaceId?: string) => (await readJson<{ stats: { last: number } | null }>(await samplesGet(
      request(`/api/nms/devices/${d.id}/samples?metric=${metric}&hours=1${interfaceId ? `&interfaceId=${interfaceId}` : ""}`), params({ id: d.id })))).body.stats?.last;
    expect(await get("ontOnline")).toBe(2);
    expect(await get("ontOffline")).toBe(2);
    expect(await get("ontLos")).toBe(1);
    expect(await get("ontPowerOff")).toBe(1);
    const pon1 = await prisma.nmsInterface.findFirstOrThrow({ where: { deviceId: d.id, ifIndex: 4 } });
    expect(await get("ponOnline", pon1.id)).toBe(2);
    expect(await get("ponOffline", pon1.id)).toBe(1);
  });

  it("reads the OLT's parts and temperatures where it lists them", async () => {
    table = sorted([
      { oid: `${ENT}.${E.descr}.1`, type: S, value: Buffer.from("V1600GS chassis") }, { oid: `${ENT}.${E.class}.1`, type: I, value: 3 },
      { oid: `${ENT}.${E.name}.1`, type: S, value: Buffer.from("V1600GS") }, { oid: `${ENT}.${E.serial}.1`, type: S, value: Buffer.from("VS16A0001") },
      { oid: `${ENT}.${E.class}.2`, type: I, value: 10 }, { oid: `${ENT}.${E.name}.2`, type: S, value: Buffer.from("GPON0/1") },
      { oid: `${ENT}.${E.class}.3`, type: I, value: 8 }, { oid: `${ENT}.${E.name}.3`, type: S, value: Buffer.from("Board temperature") },
      { oid: `${SEN}.${SC.type}.3`, type: I, value: 8 }, { oid: `${SEN}.${SC.scale}.3`, type: I, value: 9 }, { oid: `${SEN}.${SC.precision}.3`, type: I, value: 0 },
      { oid: `${SEN}.${SC.value}.3`, type: I, value: 47 }, { oid: `${SEN}.${SC.status}.3`, type: I, value: 1 },
    ]);
    expect(await readOltHardware(d, fake)).toMatchObject({ complete: true, error: null });
    const o = (await fleet()).olts[0];
    expect(o.temperatureC).toBe(47);
    expect(o.hardware).toMatchObject({ supported: true, ports: 1 });
    expect(o.hardware!.items.find((i) => i.kind === "Chassis")).toMatchObject({ name: "V1600GS", serial: "VS16A0001" });
    expect(await prisma.nmsSample.findFirst({ where: { deviceId: d.id, metric: "temperatureC" }, select: { value: true } })).toEqual({ value: 47 });
  });

  it("an OLT without the tables says so instead of showing nothing", async () => {
    table = [];
    await readOltHardware(d, fake);
    expect((await fleet()).olts[0].hardware).toMatchObject({ supported: false, items: [] });
  });

  it("needs a signed-in user with monitoring", async () => {
    signOut();
    expect((await fleetGet()).status).toBe(401);
  });
});
