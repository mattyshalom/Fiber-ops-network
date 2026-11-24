import { beforeAll, describe, expect, it } from "vitest";
import snmp from "net-snmp";
import { GET as impactRoute } from "@/app/api/nms/alarms/[id]/impact/route";
import { GET as subscriberRoute } from "@/app/api/billing/subscriptions/[id]/route";
import { HUAWEI_ONT } from "@/lib/nms/olt-huawei";
import { readConfig, readStatus } from "@/lib/nms/onts";
import type { Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** PON alarms from bursts of ONTs going offline (docs/p7-nms.md §27), on a fake Huawei OLT. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const PON = 4194312192;
const T = snmp.ObjectType;
let rows: Array<{ oid: string; type: number; value: unknown }> = [];
const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };

/** 8 ONTs on one PON port; `down` lists ONT numbers offline with a cause code (2 LOS, 13 dying gasp). */
function olt(down: Record<number, number> = {}) {
  rows = [];
  for (let ont = 0; ont < 8; ont++) {
    const k = `${PON}.${ont}`;
    rows.push({ oid: `${HUAWEI_ONT.serial}.${k}`, type: T.OctetString, value: Buffer.concat([Buffer.from("HWTC"), Buffer.from(`0000000${ont}`, "hex")]) });
    rows.push({ oid: `${HUAWEI_ONT.description}.${k}`, type: T.OctetString, value: Buffer.from(ont < 3 ? `cust ${ont}-${a.tag}` : "x") });
    rows.push({ oid: `${HUAWEI_ONT.runStatus}.${k}`, type: T.Integer, value: down[ont] ? 2 : 1 });
    rows.push({ oid: `${HUAWEI_ONT.lastDownCause}.${k}`, type: T.Integer, value: down[ont] ?? -1 });
  }
  rows.sort((x, y) => cmp(x.oid, y.oid));
}
const fake = {
  getBulk(oids: string[], _n: number, max: number, cb: (e: Error | null, vb?: unknown[]) => void) {
    const next = rows.filter((r) => cmp(r.oid, oids[0]) > 0).slice(0, max);
    setImmediate(() => cb(null, [next.length ? next : [{ oid: oids[0], type: T.EndOfMibView, value: null }]]));
  },
  close() {},
} as unknown as Session;
const device = () => ({ id: ids.olt, organizationId: a.id, name: "OLT", managementIp: "x", snmpPort: 161, snmpCredentials: "x" });
const ponAlarms = () => prisma.nmsAlarm.findMany({ where: { deviceId: ids.olt, type: { in: ["PON_LOS", "PON_POWER"] } }, orderBy: { openedAt: "asc" } });

beforeAll(async () => {
  a = await createOrg("ONT alarms");
  ids.olt = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", vendor: "Huawei", managementIp: `10.251.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, state: "UP" } })).id;
  await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: ids.olt, ifIndex: PON, name: "GPON 0/1/0", adminStatus: "up", operStatus: "up" } });
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  for (let i = 0; i < 3; i++) {
    const c = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `${i}-${a.tag}`, name: `Customer ${i}` } });
    const s = await prisma.subscription.create({ data: { organizationId: a.id, customerId: c.id, planId: plan.id, username: `cust${i}-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE" } });
    ids[`c${i}`] = c.id; ids[`s${i}`] = s.id;
  }
  // ONTs 0–2 are matched by description ("cust 0-<tag>" contains the account number "0-<tag>").
  olt();
  await readStatus(device(), fake);
  await readConfig(device(), fake);
});

describe("PON alarms", () => {
  it("a burst of lost signal opens one fibre alarm; a single ONT going down does not", async () => {
    olt({ 7: 2 });
    await readStatus(device(), fake);
    expect(await ponAlarms()).toHaveLength(0);
    olt({ 0: 2, 1: 2, 2: 2, 7: 2 });
    const r = await readStatus(device(), fake);
    expect(r).toMatchObject({ wentOffline: 3, alarms: 1 });
    const [alarm] = await ponAlarms();
    expect(alarm).toMatchObject({ type: "PON_LOS", state: "OPEN", severity: "CRITICAL", title: "GPON 0/1/0: 4 ONTs lost signal (fibre)" }); // half the port
    expect(await prisma.nmsAlarmEvent.count({ where: { alarmId: alarm.id, kind: "OPENED" } })).toBe(1);
    ids.alarm = alarm.id;
  });

  it("its impact lists the customers of the ONTs that dropped, ready for an incident about cable damage", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ scope: string; impact: { customers: Array<{ accountRef: string; via: string }> }; incident: { draft: { category: string } } }>(await impactRoute(request("/x"), params({ id: ids.alarm })));
    expect(r.body.scope).toBe("PON");
    expect(r.body.impact.customers.map((c) => c.accountRef).sort()).toEqual([`0-${a.tag}`, `1-${a.tag}`, `2-${a.tag}`]);
    expect(r.body.impact.customers[0].via).toMatch(/^ONT \d \(HWTC0000000\d\)$/);
    expect(r.body.incident.draft.category).toBe("CABLE_DAMAGE");
  });

  it("the subscriber page shows the customer's ONT", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<{ ont: { status: string; cause: string; port: string; serial: string } }>(await subscriberRoute(request("/x"), params({ id: ids.s0 })));
    expect(r.body.ont).toMatchObject({ status: "OFFLINE", cause: "LOS", port: "GPON 0/1/0", serial: "HWTC00000000" });
  });

  it("clears when the ONTs come back; a power cut is a separate alarm", async () => {
    olt({ 7: 2 });
    await readStatus(device(), fake);
    expect((await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: ids.alarm } })).state).toBe("CLEARED");
    olt({ 3: 13, 4: 13, 5: 13, 7: 2 });
    await readStatus(device(), fake);
    const open = (await ponAlarms()).filter((x) => x.state !== "CLEARED");
    expect(open.map((x) => [x.type, x.severity, x.title])).toEqual([["PON_POWER", "MINOR", "GPON 0/1/0: 3 customers lost power"]]);
  });
});
