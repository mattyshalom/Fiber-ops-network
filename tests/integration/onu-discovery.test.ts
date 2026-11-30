import { beforeAll, describe, expect, it } from "vitest";
import snmp from "net-snmp";
import { GET as discoveryGet, POST as discoveryPost } from "@/app/api/nms/discovery/route";
import { PATCH as intend } from "@/app/api/nms/discovery/[id]/route";
import { VSOL_AUTOFIND, VSOL_ONT, VSOL_ONT_MODEL } from "@/lib/nms/olt-vsol";
import { readConfig, readDiscovery, readStatus, VSOL_PROFILE, HUAWEI_PROFILE } from "@/lib/nms/onts";
import type { Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** T2: ONU discovery on a VSOL OLT, from a fake OLT shaped like the real one (docs/p13-operations-platform-plan.md). */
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

type Onu = { ont: number; serial: string; model?: string; status?: number };
/** The OLT as it answers now: registered ONUs on PON 1, and the auto-find list. */
function olt(registered: Onu[], waiting: Array<{ n: number; serial: string; model?: string; version?: string; loid?: string }> = []) {
  const rows: Row[] = [];
  for (const o of registered) {
    const k = `1.${o.ont}`;
    rows.push({ oid: `${VSOL_ONT.runStatus}.${k}`, type: I, value: o.status ?? 1 }, { oid: `${VSOL_ONT.lastDownReason}.${k}`, type: S, value: Buffer.from("N/A") },
      { oid: `${VSOL_ONT.name}.${k}`, type: S, value: Buffer.from("N/A") }, { oid: `${VSOL_ONT.serial}.${k}`, type: S, value: Buffer.from(o.serial) },
      { oid: `${VSOL_ONT_MODEL}.${k}`, type: S, value: Buffer.from(o.model ?? "unknown") });
  }
  for (const w of waiting) {
    const k = `1.${w.n}`;
    rows.push({ oid: `${VSOL_AUTOFIND.baseSerial}.${k}`, type: S, value: Buffer.from(w.serial) }, { oid: `${VSOL_AUTOFIND.baseState}.${k}`, type: I, value: 1 },
      { oid: `${VSOL_AUTOFIND.detailLoid}.${k}`, type: S, value: Buffer.from(w.loid ?? "N/A") }, { oid: `${VSOL_AUTOFIND.detailModel}.${k}`, type: S, value: Buffer.from(w.model ?? "") },
      { oid: `${VSOL_AUTOFIND.detailVersion}.${k}`, type: S, value: Buffer.from(w.version ?? "") });
  }
  table = rows.sort((x, y) => cmp(x.oid, y.oid));
}

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
let d: { id: string; organizationId: string; name: string; managementIp: string; snmpPort: number; snmpCredentials: string };
const ids = {} as Record<string, string>;
const readAll = async () => { await readStatus(d, fake, VSOL_PROFILE); await readConfig(d, fake, VSOL_PROFILE); return readDiscovery(d, fake, VSOL_PROFILE); };
type View = { discoveries: Array<{ id: string; serial: string; stage: string; source: string; needsAttention: boolean; port: string; model: string | null; firmware: string | null; maker: string | null; intendedCustomer: { id: string } | null; ont: { id: string } | null }>;
  history: Array<{ kind: string; serial: string; detail: string | null }>; duplicates: Array<{ serial: string }>; attention: number; olts: Array<{ id: string; waitingList: boolean; newOnts: boolean }> };
const view = async () => (await readJson<View>(await discoveryGet())).body;
const alarm = () => prisma.nmsAlarm.findFirst({ where: { deviceId: d.id, type: "ONU_DISCOVERED", state: { not: "CLEARED" } } });

beforeAll(async () => {
  a = await createOrg("Discovery A");
  b = await createOrg("Discovery B");
  const dev = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `VSOL-${a.tag}`, kind: "OLT", vendor: "Vsol", managementIp: "10.253.0.2", state: "UP" } });
  await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: dev.id, ifIndex: 4, name: "GPON0/1", adminStatus: "up", operStatus: "up" } });
  d = { id: dev.id, organizationId: a.id, name: dev.name, managementIp: "x", snmpPort: 161, snmpCredentials: "x" };
  ids.ada = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `DA-${a.tag}`, name: "Ada" } })).id;
});

describe("discovering ONUs (reads only)", () => {
  it("the ONTs already there when discovery starts are not 'new'", async () => {
    olt([{ ont: 1, serial: "ZTEGda515910", model: "F670LV9.0" }, { ont: 2, serial: "ZTEGd9d01615" }]);
    await readAll();
    await signInAs(a.users.ENGINEER);
    const v = await view();
    expect(v.discoveries).toEqual([]);
    expect(v.olts[0]).toMatchObject({ waitingList: true, newOnts: true });
    expect(await alarm()).toBeNull();
    const ont = await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId: d.id, ontId: 1 } });
    expect(ont).toMatchObject({ model: "F670LV9.0", vendorCode: "ZTEG" });
  });

  it("an ONU plugged in but not registered shows as waiting, with a warning alarm", async () => {
    olt([{ ont: 1, serial: "ZTEGda515910" }, { ont: 2, serial: "ZTEGd9d01615" }], [{ n: 1, serial: "ZTEGcafe0001", model: "F660", version: "V9.0.10P1N1", loid: "LOID-77" }]);
    expect(await readDiscovery(d, fake, VSOL_PROFILE)).toMatchObject({ rows: 1, added: 1, complete: true });
    const v = await view();
    expect(v.discoveries).toHaveLength(1);
    expect(v.discoveries[0]).toMatchObject({ serial: "ZTEGCAFE0001", stage: "UNREGISTERED", source: "UNREGISTERED", port: "GPON0/1", model: "F660", firmware: "V9.0.10P1N1", maker: "ZTE", needsAttention: true });
    expect(v.attention).toBe(1);
    expect((await alarm())).toMatchObject({ severity: "WARNING", title: `${d.name}: 1 new ONU (1 waiting to be registered)` });
    ids.waiting = v.discoveries[0].id;
    // A second read changes nothing.
    expect(await readDiscovery(d, fake, VSOL_PROFILE)).toMatchObject({ added: 0 });
  });

  it("NOC staff note who it is for; others cannot", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await intend(request("/x", { method: "PATCH", body: { customerId: ids.ada } }), params({ id: ids.waiting })))!.status).toBe(403);
    await signInAs(b.users.NOC_ENGINEER);
    expect((await intend(request("/x", { method: "PATCH", body: { customerId: ids.ada } }), params({ id: ids.waiting })))!.status).toBe(404);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await intend(request("/x", { method: "PATCH", body: { customerId: ids.ada } }), params({ id: ids.waiting })))!.status).toBe(200);
    expect((await view()).discoveries[0].intendedCustomer?.id).toBe(ids.ada);
  });

  it("once registered on the OLT it moves on; with no customer it waits to be linked", async () => {
    olt([{ ont: 1, serial: "ZTEGda515910" }, { ont: 2, serial: "ZTEGd9d01615" }, { ont: 3, serial: "ZTEGcafe0001", model: "F660" }]);
    await readAll();
    const v = await view();
    expect(v.discoveries).toHaveLength(1);
    expect(v.discoveries[0]).toMatchObject({ serial: "ZTEGCAFE0001", stage: "REGISTERED", needsAttention: true });
    expect((await alarm())?.title).toBe(`${d.name}: 1 new ONU (1 new with no customer)`);
    expect(v.history.map((h) => [h.kind, h.serial])).toEqual([["REGISTERED", "ZTEGCAFE0001"]]);
    // Linking it to the customer clears it and the alarm.
    await prisma.nmsOnt.update({ where: { id: v.discoveries[0].ont!.id }, data: { customerId: ids.ada, matchedBy: "MANUAL" } });
    await readDiscovery(d, fake, VSOL_PROFILE);
    expect((await view()).attention).toBe(0);
    expect(await alarm()).toBeNull();
  });

  it("an ONT that registers by itself (auto-learn) and serves no customer is noticed too", async () => {
    olt([{ ont: 1, serial: "ZTEGda515910" }, { ont: 2, serial: "ZTEGd9d01615" }, { ont: 3, serial: "ZTEGcafe0001" }, { ont: 4, serial: "VSOL00ab0004" }]);
    await readAll();
    const fresh = (await view()).discoveries.find((x) => x.serial === "VSOL00AB0004")!;
    expect(fresh).toMatchObject({ source: "NEW_ONT", stage: "REGISTERED", needsAttention: true, maker: "VSOL" });
    // Dismissed by a person (a test ONU): no longer counted, restored on request.
    await signInAs(a.users.NOC_ENGINEER);
    expect((await discoveryPost(request("/x", { body: { action: "dismiss", id: fresh.id, note: "bench test unit" } })))!.status).toBe(200);
    expect((await view()).attention).toBe(0);
    expect(await alarm()).toBeNull();
    expect(await prisma.auditEvent.count({ where: { action: "ONU_DISCOVERY_DISMISSED", entityId: fresh.id } })).toBe(1);
  });

  it("records replacements, moves (the customer link follows) and removals, and lists duplicate serials", async () => {
    // ONT 1 gets a new serial (replaced); Ada's ONU (ONT 3) is moved to ONT 5; ONT 4 is taken off.
    olt([{ ont: 1, serial: "ZTEGbeef0001" }, { ont: 2, serial: "ZTEGd9d01615" }, { ont: 3, serial: "ZTEGcafe0001" }, { ont: 5, serial: "ZTEGcafe0001" }]);
    await readStatus(d, fake, VSOL_PROFILE);
    await readConfig(d, fake, VSOL_PROFILE);
    const moved = await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId: d.id, ontId: 5 } });
    expect(moved).toMatchObject({ customerId: ids.ada, matchedBy: "MOVED" });
    const v = await view();
    const kinds = v.history.map((h) => `${h.kind} ${h.serial}${h.detail ? ` (${h.detail})` : ""}`);
    expect(kinds).toEqual(expect.arrayContaining([
      "SERIAL_CHANGED ZTEGBEEF0001 (ZTEGDA515910 → ZTEGBEEF0001)",
      `MOVED ZTEGCAFE0001 (from ${d.name} GPON0/1 ONT 3)`,
      "REMOVED VSOL00AB0004",
    ]));
    expect(v.duplicates.map((g) => g.serial)).toEqual(["ZTEGCAFE0001"]);
  });

  it("reading now is for NOC staff, and nothing reaches across organizations", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await discoveryPost(request("/x", { body: { action: "refresh", deviceId: d.id } })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    await prisma.nmsWorkerState.upsert({ where: { key: `ont.discover.${d.id}` }, create: { key: `ont.discover.${d.id}`, value: new Date().toISOString() }, update: {} });
    expect((await discoveryPost(request("/x", { body: { action: "refresh", deviceId: d.id } })))!.status).toBe(200);
    expect((await prisma.nmsWorkerState.findUniqueOrThrow({ where: { key: `ont.discover.${d.id}` } })).value).toBe("2000-01-01T00:00:00.000Z");
    await signInAs(b.users.ORG_ADMIN);
    const other = await view();
    expect(other.discoveries).toEqual([]);
    expect(other.history).toEqual([]);
    expect((await discoveryPost(request("/x", { body: { action: "dismiss", id: ids.waiting } })))!.status).toBe(404);
  });

  it("a Huawei OLT's waiting list is not read (not checked on a real one)", async () => {
    expect(await readDiscovery(d, fake, HUAWEI_PROFILE)).toEqual({ rows: 0, complete: true, error: null, added: 0, left: 0 });
  });
});
