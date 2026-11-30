import { beforeAll, describe, expect, it } from "vitest";
import snmp from "net-snmp";
import { GET as ipamGet, POST as ipamPost } from "@/app/api/nms/ipam/route";
import { IP_MIB, readDeviceAddresses, readAddressesNow } from "@/lib/ipam/collect";
import type { Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** T6: IP address management (docs/p13-operations-platform-plan.md). */
type Row = { oid: string; type: number; value: unknown };
let table: Row[] = [];
const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
const fake = {
  getBulk(oids: string[], _n: number, max: number, cb: (e: Error | null, vb?: unknown[]) => void) {
    const next = table.filter((r) => cmp(r.oid, oids[0]) > 0).slice(0, max);
    setImmediate(() => cb(null, [next.length ? next : [{ oid: oids[0], type: snmp.ObjectType.EndOfMibView, value: null }]]));
  },
  close() {},
} as unknown as Session;
const T = snmp.ObjectType;

type Data = { prefixes: Array<{ id: string; cidr: string; depth: number; used: number; utilization: number | null; class: string }>; problems: Array<{ kind: string; address?: string; cidr?: string }>;
  suggestions: Array<{ cidr: string; seenOn: string[] }>; vlans: Array<{ vid: number; seenOn: string[] }>; vlanSuggestions: Array<{ vid: number }>; counts: { addresses: number; bySource: Record<string, number> } };
type Found = { within: string[]; results: Array<{ address: string; source: string; holder: string; mac?: string | null; online?: boolean }> };

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const post = (body: Record<string, unknown>) => ipamPost(request("/api/nms/ipam", { body }));
const view = async () => (await readJson<Data>(await ipamGet(request("/api/nms/ipam")))).body;
const find = async (q: string) => (await readJson<Found>(await ipamGet(request(`/api/nms/ipam?q=${encodeURIComponent(q)}`)))).body;

beforeAll(async () => {
  a = await createOrg("IPAM A");
  b = await createOrg("IPAM B");
  const router = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `core-${a.tag}`, kind: "ROUTER", managementIp: "10.99.1.1" } });
  await prisma.nmsInterface.createMany({ data: [
    { organizationId: a.id, deviceId: router.id, ifIndex: 2, name: "ether2-UPLINK", adminStatus: "up", operStatus: "up" },
    { organizationId: a.id, deviceId: router.id, ifIndex: 10, name: "vlan300-pppoe", adminStatus: "up", operStatus: "up" },
  ] });
  ids.router = router.id;
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Home", downloadKbps: 10000, uploadKbps: 10000, priceKobo: 1_000_000 } });
  const [ada, bayo] = await Promise.all(["Ada", "Bayo"].map((name, i) => prisma.customer.create({ data: { organizationId: a.id, accountRef: `IP${i}-${a.tag}`, name } })));
  Object.assign(ids, { ada: ada.id, bayo: bayo.id });
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `ada-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", accessType: "STATIC", staticIp: "102.89.10.2" } });
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: bayo.id, planId: plan.id, username: `bayo-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE" } });
  // Bayo's PPPoE session got 10.30.0.7 (online now).
  await prisma.$executeRaw`INSERT INTO radius.radacct (acctsessionid, acctuniqueid, username, nasipaddress, acctstarttime, acctupdatetime, framedipaddress)
    VALUES ('s1', ${`u-${a.tag}`}, ${`bayo-${a.tag}`}, '10.99.1.1', now() - interval '1 hour', now(), '10.30.0.7')`;
});

describe("recording prefixes, VLANs and addresses", () => {
  it("adds prefixes (IPv4 and IPv6), refuses bad or repeated ones; only NOC staff and administrators", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await post({ action: "prefix-create", cidr: "10.30.0.0/24", use: "PPPOE_POOL" }))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await post({ action: "prefix-create", cidr: "10.30.0.5/24", use: "PPPOE_POOL" }))!.status).toBe(400);
    for (const [cidr, use] of [["10.0.0.0/8", "INFRASTRUCTURE"], ["10.30.0.0/24", "PPPOE_POOL"], ["102.89.10.0/29", "CUSTOMER_STATIC"], ["2001:db8::/32", "PUBLIC_BLOCK"]]) {
      expect((await post({ action: "prefix-create", cidr, use, asn: cidr.startsWith("102") ? 37000 : null, announced: cidr.startsWith("102") }))!.status).toBe(201);
    }
    expect((await post({ action: "prefix-create", cidr: "10.30.0.0/24", use: "OTHER" }))!.status).toBe(409);
    const v = await view();
    expect(v.prefixes.map((p) => [p.cidr, p.depth, p.class])).toEqual([["10.0.0.0/8", 0, "PRIVATE"], ["10.30.0.0/24", 1, "PRIVATE"], ["102.89.10.0/29", 0, "PUBLIC"], ["2001:db8::/32", 0, "DOCUMENTATION"]]);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "IPAM_PREFIX_CREATED" } })).toBe(4);
  });

  it("knows subscription static IPs and PPPoE session addresses without being told", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const v = await view();
    expect(v.counts.bySource).toMatchObject({ SUBSCRIPTION: 1, SESSION: 1 });
    expect(v.prefixes.find((p) => p.cidr === "10.30.0.0/24")).toMatchObject({ used: 1, utilization: 0.4 });
    expect(v.prefixes.find((p) => p.cidr === "102.89.10.0/29")).toMatchObject({ used: 1 });
    const one = await find("10.30.0.7");
    expect(one.within).toEqual(["10.0.0.0/8", "10.30.0.0/24"]);
    expect(one.results).toEqual([expect.objectContaining({ source: "SESSION", online: true, holder: `IP1-${a.tag} · Bayo (bayo-${a.tag})` })]);
  });

  it("records an address, refuses one already recorded, and releases it", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ id: string }>(await post({ action: "assign", address: "102.89.10.3", kind: "GATEWAY", deviceId: ids.router, description: "gateway for static customers" }));
    expect(r.status).toBe(201);
    expect((await post({ action: "assign", address: "102.89.10.3", kind: "STATIC" }))!.status).toBe(409);
    expect((await post({ action: "assign", address: "not-an-ip", kind: "STATIC" }))!.status).toBe(400);
    expect((await find("gateway for static")).results.map((x) => x.address)).toEqual(["102.89.10.3"]);
    expect((await post({ action: "unassign", id: r.body.id }))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: { in: ["IPAM_ADDRESS_ASSIGNED", "IPAM_ADDRESS_RELEASED"] } } })).toBe(2);
  });

  it("VLANs: recorded, and those seen in device interface names are suggested", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await readJson<Data>(await ipamGet(request("/x")))).body.vlanSuggestions.map((s) => s.vid)).toEqual([300]);
    expect((await post({ action: "vlan-create", vid: 300, name: "PPPoE customers" }))!.status).toBe(201);
    expect((await post({ action: "vlan-create", vid: 300, name: "again" }))!.status).toBe(409);
    expect((await post({ action: "vlan-create", vid: 5000, name: "bad" }))!.status).toBe(400);
    const v = await view();
    expect(v.vlans).toEqual([expect.objectContaining({ vid: 300, seenOn: [`core-${a.tag} · vlan300-pppoe`] })]);
    expect(v.vlanSuggestions).toEqual([]);
  });
});

describe("what the routers report (reads only)", () => {
  it("reads interface addresses and the ARP table, suggests unrecorded networks", async () => {
    table = [
      { oid: `${IP_MIB.ifIndex}.172.16.5.1`, type: T.Integer, value: 2 }, { oid: `${IP_MIB.ifIndex}.127.0.0.1`, type: T.Integer, value: 1 },
      { oid: `${IP_MIB.netmask}.172.16.5.1`, type: T.IpAddress, value: "255.255.255.252" }, { oid: `${IP_MIB.netmask}.127.0.0.1`, type: T.IpAddress, value: "255.0.0.0" },
      { oid: `${IP_MIB.arp}.2.172.16.5.2`, type: T.OctetString, value: Buffer.from("4c5e0c112233", "hex") },
      { oid: `${IP_MIB.arp}.10.102.89.10.2`, type: T.OctetString, value: Buffer.from("aabbcc000001", "hex") },
    ].sort((x, y) => cmp(x.oid, y.oid));
    const d = { id: ids.router, organizationId: a.id, name: `core-${a.tag}`, managementIp: "x", snmpPort: 161, snmpCredentials: "x" };
    expect(await readDeviceAddresses(d, fake)).toEqual({ addresses: 2, arp: 2, complete: true, error: null });
    await signInAs(a.users.NOC_ENGINEER);
    const v = await view();
    expect(v.suggestions).toEqual([{ cidr: "172.16.5.0/30", class: "PRIVATE", seenOn: [`core-${a.tag} · ether2-UPLINK (172.16.5.1)`] }]);
    expect((await find("4C:5E:0C:11:22:33")).results).toEqual([expect.objectContaining({ address: "172.16.5.2", source: "ARP" })]);
    expect(v.counts.bySource).toMatchObject({ INTERFACE: 1, ARP: 2 });
    // "Read routers now" makes the hourly read due.
    await prisma.nmsWorkerState.upsert({ where: { key: `ipam.read.${ids.router}` }, create: { key: `ipam.read.${ids.router}`, value: new Date().toISOString() }, update: {} });
    expect(await readAddressesNow(a.id)).toBe(1);
    expect((await prisma.nmsWorkerState.findUniqueOrThrow({ where: { key: `ipam.read.${ids.router}` } })).value).toBe("2000-01-01T00:00:00.000Z");
  });
});

describe("problems", () => {
  it("finds an address used by two customers, a static IP inside a pool, and a reserved address in use", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    // Ada's static IP also handed out in a PPPoE session to Bayo (online).
    await prisma.$executeRaw`INSERT INTO radius.radacct (acctsessionid, acctuniqueid, username, nasipaddress, acctstarttime, acctupdatetime, framedipaddress)
      VALUES ('s2', ${`u2-${a.tag}`}, ${`bayo-${a.tag}`}, '10.99.1.1', now(), now(), '102.89.10.2')`;
    await post({ action: "assign", address: "10.30.0.9", kind: "STATIC", customerId: ids.ada, description: "CCTV" });
    await post({ action: "assign", address: "172.16.5.2", kind: "RESERVED" });
    const kinds = (await view()).problems.map((p) => `${p.kind} ${p.address ?? p.cidr}`);
    expect(kinds).toEqual(expect.arrayContaining(["TWO_CUSTOMERS 102.89.10.2", "STATIC_IN_POOL 10.30.0.9", "RESERVED_IN_USE 172.16.5.2"]));
  });

  it("keeps organizations apart", async () => {
    await signInAs(b.users.ORG_ADMIN);
    const v = await view();
    expect(v.prefixes).toEqual([]);
    expect(v.counts.addresses).toBe(0);
    expect((await find("10.30.0.7")).results).toEqual([]);
    const theirs = await prisma.ipPrefix.findFirstOrThrow({ where: { organizationId: a.id } });
    expect((await post({ action: "prefix-delete", id: theirs.id }))!.status).toBe(404);
  });
});
