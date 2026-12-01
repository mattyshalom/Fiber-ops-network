import { beforeAll, describe, expect, it } from "vitest";
import snmp from "net-snmp";
import { GET as listOnts } from "@/app/api/nms/devices/[id]/onts/route";
import { PATCH as linkOnt } from "@/app/api/nms/onts/[id]/route";
import { HUAWEI_ONT } from "@/lib/nms/olt-huawei";
import { readConfig, readLight, readStatus, VSOL_PROFILE, ZTE_PROFILE } from "@/lib/nms/onts";
import { ZTE_ONT } from "@/lib/nms/olt-zte";
import { VSOL_ONT } from "@/lib/nms/olt-vsol";
import type { Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** ONTs on a Huawei OLT (docs/p7-nms.md §26), read from a fake OLT shaped like the real walk. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const PON1 = 4194312192; const PON2 = 4194312448;
type Row = { oid: string; type: number; value: unknown };
let table: Row[] = [];

const T = snmp.ObjectType;
const sn = (hex: string) => Buffer.concat([Buffer.from("HWTC"), Buffer.from(hex, "hex")]);
function build(over: { status?: Record<string, number>; rx?: Record<string, number> } = {}) {
  const onts = [[PON1, 0], [PON1, 1], [PON2, 0], [PON2, 1]] as const;
  const rows: Row[] = [];
  const st = over.status ?? {}; const rx = over.rx ?? {};
  onts.forEach(([pon, ont], i) => {
    const k = `${pon}.${ont}`;
    rows.push({ oid: `${HUAWEI_ONT.serial}.${k}`, type: T.OctetString, value: sn(["9D52A4A4", "66A77EA2", "146D26A4", "0000BEEF"][i]) });
    rows.push({ oid: `${HUAWEI_ONT.description}.${k}`, type: T.OctetString, value: Buffer.from(["ORE OMOLE ada-" + a.tag + " FAT3 4", "GAT Bayo house", "MAG Chi " + `TB-${a.tag}`, "spare"][i]) });
    rows.push({ oid: `${HUAWEI_ONT.runStatus}.${k}`, type: T.Integer, value: st[k] ?? [1, 2, 1, 2][i] });
    rows.push({ oid: `${HUAWEI_ONT.lastDownCause}.${k}`, type: T.Integer, value: [13, 2, -1, 13][i] });
    rows.push({ oid: `${HUAWEI_ONT.temperature}.${k}`, type: T.Integer, value: [53, 2147483647, 49, 2147483647][i] });
    rows.push({ oid: `${HUAWEI_ONT.txPower}.${k}`, type: T.Integer, value: [233, 2147483647, 221, 2147483647][i] });
    rows.push({ oid: `${HUAWEI_ONT.rxPower}.${k}`, type: T.Integer, value: rx[k] ?? [-2568, 2147483647, -2841, 2147483647][i] });
  });
  const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
  table = rows.sort((x, y) => cmp(x.oid, y.oid));
}
/** A fake SNMP session answering GetBulk from `table`, then endOfMibView. */
const fake = {
  getBulk(oids: string[], _n: number, max: number, cb: (e: Error | null, vb?: unknown[]) => void) {
    const start = oids[0];
    const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
    const next = table.filter((r) => cmp(r.oid, start) > 0).slice(0, max);
    const out = next.length ? next : [{ oid: start, type: T.EndOfMibView, value: null }];
    setImmediate(() => cb(null, [out]));
  },
  close() {},
} as unknown as Session;

beforeAll(async () => {
  a = await createOrg("ONTs");
  const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", vendor: "Huawei", managementIp: `10.250.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, state: "UP" } });
  ids.olt = olt.id;
  await prisma.nmsInterface.createMany({ data: [{ organizationId: a.id, deviceId: olt.id, ifIndex: PON1, name: "GPON 0/1/0", adminStatus: "up", operStatus: "up" }, { organizationId: a.id, deviceId: olt.id, ifIndex: PON2, name: "GPON 0/1/1", adminStatus: "up", operStatus: "up" }] });
  // Ada: matched by her PPPoE user name in the description. Chi: by account number. Bayo: by the serial recorded at installation.
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TA-${a.tag}`, name: "Ada Obi" } });
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `ada-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE" } });
  ids.ada = ada.id;
  ids.chi = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TB-${a.tag}`, name: "Chi Eze" } })).id;
  ids.bayo = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TC-${a.tag}`, name: "Bayo Ade" } })).id;
  await prisma.serviceRequest.create({ data: { organizationId: a.id, name: "Bayo Ade", phone: "+2348030000000", address: "x", stage: "DONE", customerId: ids.bayo, ontSerial: "48575443 66A77EA2" } });
  build();
});

const device = () => ({ id: ids.olt, organizationId: a.id, name: "OLT", managementIp: "x", snmpPort: 161, snmpCredentials: "x" });

describe("reading ONTs from a Huawei OLT", () => {
  it("reads status, why each went down, serials, descriptions, and matches customers", async () => {
    const st = await readStatus(device(), fake);
    expect(st).toMatchObject({ rows: 4, complete: true });
    const cfg = await readConfig(device(), fake);
    expect(cfg).toMatchObject({ rows: 4, complete: true, matched: 3 });
    const onts = await prisma.nmsOnt.findMany({ where: { deviceId: ids.olt }, orderBy: [{ ponIfIndex: "asc" }, { ontId: "asc" }] });
    expect(onts.map((o) => [o.serial, o.status, o.lastDownCause, o.customerId, o.matchedBy])).toEqual([
      ["HWTC9D52A4A4", "ONLINE", "DYING_GASP", ids.ada, "DESCRIPTION"],
      ["HWTC66A77EA2", "OFFLINE", "LOS", ids.bayo, "SERIAL"],
      ["HWTC146D26A4", "ONLINE", null, ids.chi, "DESCRIPTION"],
      ["HWTC0000BEEF", "OFFLINE", "DYING_GASP", null, null],
    ]);
  });

  it("reads light per PON port, and notices ONTs that go offline", async () => {
    const light = await readLight(device(), fake);
    expect(light).toMatchObject({ rows: 4, complete: true });
    const ada = await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId: ids.olt, customerId: ids.ada } });
    expect(ada).toMatchObject({ rxDbm: -25.68, txDbm: 2.33, temperatureC: 53 });
    build({ status: { [`${PON1}.0`]: 2 } });
    const again = await readStatus(device(), fake);
    expect(again).toMatchObject({ wentOffline: 1, cameOnline: 0 });
  });
});

describe("the ONT list", () => {
  it("summarises, filters, and lets NOC link an ONT by hand", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ summary: Record<string, number>; pons: Array<{ name: string; total: number; los: number }>; onts: Array<{ id: string; serial: string; customer: { accountRef: string; name: string | null } | null }> }>(
      await listOnts(request(`/api/nms/devices/${ids.olt}/onts`), params({ id: ids.olt })));
    expect(r.body.summary).toMatchObject({ total: 4, online: 1, offline: 3, los: 1, dyingGasp: 2, critical: 1, matched: 3 });
    expect(r.body.pons.map((p) => [p.name, p.total, p.los])).toEqual([["GPON 0/1/0", 2, 1], ["GPON 0/1/1", 2, 0]]);
    const unmatched = await readJson<{ onts: Array<{ id: string; serial: string }> }>(await listOnts(request(`/api/nms/devices/${ids.olt}/onts?unmatched=1`), params({ id: ids.olt })));
    expect(unmatched.body.onts.map((o) => o.serial)).toEqual(["HWTC0000BEEF"]);
    const spare = unmatched.body.onts[0].id;
    await signInAs(a.users.ENGINEER);
    expect((await linkOnt(request("/x", { method: "PATCH", body: { customerId: ids.chi } }), params({ id: spare })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await linkOnt(request("/x", { method: "PATCH", body: { customerId: ids.chi } }), params({ id: spare })))!.status).toBe(200);
    expect(await prisma.nmsOnt.findUniqueOrThrow({ where: { id: spare } })).toMatchObject({ customerId: ids.chi, matchedBy: "MANUAL" });
    expect(await prisma.auditEvent.count({ where: { entityId: spare, action: "NMS_ONT_CUSTOMER_LINKED" } })).toBe(1);
  });
});

describe("reading ONUs from a VSOL OLT", () => {
  it("text values, the down reason, and ONUs placed on the GPON0/n port", async () => {
    const vsol = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `VSOL-${a.tag}`, kind: "OLT", vendor: "Vsol", managementIp: `10.252.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, state: "UP" } });
    await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: vsol.id, ifIndex: 4, name: "GPON0/1", adminStatus: "up", operStatus: "up" } });
    const S = snmp.ObjectType.OctetString; const I = snmp.ObjectType.Integer;
    const rows: Row[] = [
      { oid: `${VSOL_ONT.runStatus}.1.1`, type: I, value: 1 }, { oid: `${VSOL_ONT.runStatus}.1.2`, type: I, value: 2 }, { oid: `${VSOL_ONT.runStatus}.1.3`, type: I, value: 2 },
      { oid: `${VSOL_ONT.name}.1.1`, type: S, value: Buffer.from("N/A") }, { oid: `${VSOL_ONT.name}.1.2`, type: S, value: Buffer.from("N/A") }, { oid: `${VSOL_ONT.name}.1.3`, type: S, value: Buffer.from("N/A") },
      { oid: `${VSOL_ONT.lastDownReason}.1.1`, type: S, value: Buffer.from("Power Off") }, { oid: `${VSOL_ONT.lastDownReason}.1.2`, type: S, value: Buffer.from("Power Off") }, { oid: `${VSOL_ONT.lastDownReason}.1.3`, type: S, value: Buffer.from("Onu Los") },
      { oid: `${VSOL_ONT.serial}.1.1`, type: S, value: Buffer.from("ZTEGda515910") }, { oid: `${VSOL_ONT.serial}.1.2`, type: S, value: Buffer.from("ZTEGd9d01615") }, { oid: `${VSOL_ONT.serial}.1.3`, type: S, value: Buffer.from("ZTEG00000003") },
      { oid: `${VSOL_ONT.temperature}.1.1`, type: S, value: Buffer.from("46.22") }, { oid: `${VSOL_ONT.txPower}.1.1`, type: S, value: Buffer.from("2.17") }, { oid: `${VSOL_ONT.rxPower}.1.1`, type: S, value: Buffer.from("-12.15") },
      { oid: `${VSOL_ONT.rxPower}.1.2`, type: S, value: Buffer.from("") },
    ];
    const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
    table = rows.sort((x, y) => cmp(x.oid, y.oid));
    const d = { id: vsol.id, organizationId: a.id, name: "VSOL", managementIp: "x", snmpPort: 161, snmpCredentials: "x" };
    expect(await readStatus(d, fake, VSOL_PROFILE)).toMatchObject({ rows: 3, complete: true });
    expect(await readConfig(d, fake, VSOL_PROFILE)).toMatchObject({ rows: 3, complete: true });
    expect(await readLight(d, fake, VSOL_PROFILE)).toMatchObject({ complete: true });
    const onus = await prisma.nmsOnt.findMany({ where: { deviceId: vsol.id }, orderBy: { ontId: "asc" } });
    expect(onus.map((o) => [o.ponIfIndex, o.ontId, o.serial, o.status, o.lastDownCause, o.description, o.rxDbm, o.txDbm, o.temperatureC])).toEqual([
      [4, 1, "ZTEGDA515910", "ONLINE", "DYING_GASP", null, -12.15, 2.17, 46.22],
      [4, 2, "ZTEGD9D01615", "OFFLINE", "DYING_GASP", null, null, null, null],
      [4, 3, "ZTEG00000003", "OFFLINE", "LOS", null, null, null, null],
    ]);
  });
});


describe("reading ONUs from a ZTE OLT (from ZTE's MIB, unverified)", () => {
  it("phase state as status and reason, binary and text serials, light with its trailing .1, read port by port", async () => {
    const zte = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `C320-${a.tag}`, kind: "OLT", vendor: "ZTE", managementIp: `10.251.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, state: "UP" } });
    const P = 268501248;
    await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: zte.id, ifIndex: P, name: "gpon-olt_1/2/1", adminStatus: "up", operStatus: "up" } });
    const S = snmp.ObjectType.OctetString; const I = snmp.ObjectType.Integer;
    const zsn = (hex: string) => Buffer.concat([Buffer.from("ZTEG"), Buffer.from(hex, "hex")]);
    const rows: Row[] = [
      { oid: `${ZTE_ONT.phaseState}.${P}.1`, type: I, value: 4 }, { oid: `${ZTE_ONT.phaseState}.${P}.2`, type: I, value: 5 }, { oid: `${ZTE_ONT.phaseState}.${P}.3`, type: I, value: 2 },
      { oid: `${ZTE_ONT.serial}.${P}.1`, type: S, value: zsn("c0a1b2c3") }, { oid: `${ZTE_ONT.serial}.${P}.2`, type: S, value: Buffer.from("1,ZTEGc0a1b2c4") }, { oid: `${ZTE_ONT.serial}.${P}.3`, type: S, value: zsn("c0a1b2c5") },
      { oid: `${ZTE_ONT.name}.${P}.1`, type: S, value: Buffer.from(`ada-${a.tag}`) }, { oid: `${ZTE_ONT.name}.${P}.2`, type: S, value: Buffer.from("") }, { oid: `${ZTE_ONT.name}.${P}.3`, type: S, value: Buffer.from("spare") },
      { oid: `${ZTE_ONT.type}.${P}.1`, type: S, value: Buffer.from("ZTE-F660") },
      { oid: `${ZTE_ONT.rxPower}.${P}.1.1`, type: I, value: 5000 }, { oid: `${ZTE_ONT.rxPower}.${P}.2.1`, type: I, value: 65535 },
      { oid: `${ZTE_ONT.txPower}.${P}.1.1`, type: I, value: 16250 },
    ];
    const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
    table = rows.sort((x, y) => cmp(x.oid, y.oid));
    const d = { id: zte.id, organizationId: a.id, name: "C320", managementIp: "x", snmpPort: 161, snmpCredentials: "x" };
    expect(await readStatus(d, fake, ZTE_PROFILE)).toMatchObject({ rows: 3, complete: true });
    expect(await readConfig(d, fake, ZTE_PROFILE)).toMatchObject({ rows: 3, complete: true });
    expect(await readLight(d, fake, ZTE_PROFILE)).toMatchObject({ rows: 2, complete: true });
    const onus = await prisma.nmsOnt.findMany({ where: { deviceId: zte.id }, orderBy: { ontId: "asc" } });
    expect(onus.map((o) => [o.ponIfIndex, o.ontId, o.serial, o.status, o.lastDownCause, o.description, o.model, o.rxDbm, o.txDbm, o.temperatureC])).toEqual([
      [P, 1, "ZTEGC0A1B2C3", "ONLINE", null, `ada-${a.tag}`, "ZTE-F660", -20, 2.5, null],
      [P, 2, "ZTEGC0A1B2C4", "OFFLINE", "DYING_GASP", null, null, null, null, null],
      [P, 3, "ZTEGC0A1B2C5", "OFFLINE", "LOS", "spare", null, null, null, null],
    ]);
    // Ada is matched by her PPPoE user name in the ONU's name, as on the other makes.
    expect(onus[0].customerId).toBe(ids.ada);
  });
});
