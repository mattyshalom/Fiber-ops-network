import { afterAll, beforeAll, describe, expect, it } from "vitest";
import snmp from "net-snmp";
import { GET as routingGet } from "@/app/api/nms/routing/route";
import { encryptCredentials } from "@/lib/nms/credentials";
import { BGP_COLUMNS as B, BGP_PEER, OSPF_COLUMNS as O, OSPF_NBR, readNeighbors } from "@/lib/nms/neighbors";
import type { Session } from "@/lib/nms/snmp-walk";
import { clearTrapCache, handleTrap, type TrapPdu } from "@/lib/nms/traps";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** T8: BGP / OSPF neighbours from a fake router, and SNMP traps (handled directly and over UDP). */
type Row = { oid: string; type: number; value: unknown };
let table: Row[] = [];
const I = snmp.ObjectType.Integer; const IP = snmp.ObjectType.IpAddress; const S = snmp.ObjectType.OctetString;
const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
const fake = {
  getBulk(oids: string[], _n: number, max: number, cb: (e: Error | null, vb?: unknown[]) => void) {
    const next = table.filter((r) => cmp(r.oid, oids[0]) > 0).slice(0, max);
    setImmediate(() => cb(null, [next.length ? next : [{ oid: oids[0], type: snmp.ObjectType.EndOfMibView, value: null }]]));
  },
  close() {},
} as unknown as Session;
type Peer = { addr: string; state: number; admin?: number; as: number };
function router(peers: Peer[], ospf: Array<{ addr: string; rid: string; state: number }>) {
  table = [
    ...peers.flatMap((p) => [
      { oid: `${BGP_PEER}.${B.state}.${p.addr}`, type: I, value: p.state }, { oid: `${BGP_PEER}.${B.admin}.${p.addr}`, type: I, value: p.admin ?? 2 },
      { oid: `${BGP_PEER}.${B.remoteAddr}.${p.addr}`, type: IP, value: p.addr }, { oid: `${BGP_PEER}.${B.remoteAs}.${p.addr}`, type: I, value: p.as },
      { oid: `${BGP_PEER}.${B.lastError}.${p.addr}`, type: S, value: Buffer.from([0, 0]) }, { oid: `${BGP_PEER}.${B.established}.${p.addr}`, type: I, value: p.state === 6 ? 3600 : 0 },
    ]),
    ...ospf.flatMap((n) => [
      { oid: `${OSPF_NBR}.${O.address}.${n.addr}.0`, type: IP, value: n.addr }, { oid: `${OSPF_NBR}.${O.routerId}.${n.addr}.0`, type: IP, value: n.rid }, { oid: `${OSPF_NBR}.${O.state}.${n.addr}.0`, type: I, value: n.state },
    ]),
  ].sort((x, y) => cmp(x.oid, y.oid));
}

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
let core: { id: string; organizationId: string; name: string };
let oltId = ""; let trapAddr = "";
const alarm = (type: string) => prisma.nmsAlarm.findFirst({ where: { deviceId: core.id, type, state: { not: "CLEARED" } } });

beforeAll(async () => {
  a = await createOrg("Routing A");
  b = await createOrg("Routing B");
  // Unique test addresses so traps cannot match another test's devices.
  const n = Math.floor(Math.random() * 200) + 20;
  trapAddr = `127.0.${n}.1`;
  const creds = encryptCredentials({ version: "V2C", community: `trap-${a.tag}` });
  const d = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `CORE-${a.tag}`, kind: "ROUTER", managementIp: trapAddr, state: "UP", snmpVersion: "V2C", snmpCredentials: creds } });
  core = { id: d.id, organizationId: a.id, name: d.name };
  oltId = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", managementIp: `127.0.${n}.2`, state: "UP", snmpVersion: "V2C", snmpCredentials: creds } })).id;
  await prisma.nmsWorkerState.create({ data: { key: `ont.status.${oltId}`, value: new Date().toISOString() } });
  clearTrapCache();
});

describe("BGP and OSPF neighbours (reads only)", () => {
  it("stores what the router lists; a peer that was never up is not alarmed", async () => {
    router([{ addr: "192.0.2.1", state: 6, as: 64500 }, { addr: "192.0.2.9", state: 3, as: 64509 }], [{ addr: "10.10.0.2", rid: "2.2.2.2", state: 8 }]);
    expect(await readNeighbors(core, fake)).toMatchObject({ neighbors: 3, complete: true, alarms: 0 });
    const rows = await prisma.nmsNeighbor.findMany({ where: { deviceId: core.id }, orderBy: { peer: "asc" } });
    expect(rows.map((r) => [r.protocol, r.peer, r.state, r.everUp])).toEqual([["OSPF", "10.10.0.2", "full", true], ["BGP", "192.0.2.1", "established", true], ["BGP", "192.0.2.9", "active", false]]);
  });

  it("an established peer that drops raises one major alarm listing it; an administrative stop does not", async () => {
    router([{ addr: "192.0.2.1", state: 1, as: 64500 }, { addr: "192.0.2.9", state: 1, admin: 1, as: 64509 }], [{ addr: "10.10.0.2", rid: "2.2.2.2", state: 8 }]);
    expect((await readNeighbors(core, fake)).alarms).toBe(1);
    expect(await alarm("BGP_PEER_DOWN")).toMatchObject({ severity: "MAJOR", title: `${core.name}: 1 BGP peer down`, detail: "192.0.2.1 (AS 64500) idle" });
  });

  it("an OSPF neighbour that is no longer listed is down too; all back clears both alarms", async () => {
    router([{ addr: "192.0.2.1", state: 1, as: 64500 }], []);
    await readNeighbors(core, fake);
    expect(await alarm("OSPF_NEIGHBOR_DOWN")).toMatchObject({ detail: "10.10.0.2 gone" });
    router([{ addr: "192.0.2.1", state: 6, as: 64500 }], [{ addr: "10.10.0.2", rid: "2.2.2.2", state: 8 }]);
    expect((await readNeighbors(core, fake)).alarms).toBe(2);
    expect(await alarm("BGP_PEER_DOWN")).toBeNull();
    expect(await alarm("OSPF_NEIGHBOR_DOWN")).toBeNull();
  });

  it("a router without the tables lists nothing and raises nothing", async () => {
    table = [];
    const quiet = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `SW-${a.tag}`, kind: "SWITCH", managementIp: "10.253.9.9", state: "UP" } });
    expect(await readNeighbors({ id: quiet.id, organizationId: a.id, name: quiet.name }, fake)).toMatchObject({ neighbors: 0, complete: true, alarms: 0 });
  });
});

describe("SNMP traps", () => {
  const v2 = (community: string | undefined, trapOid: string): TrapPdu => ({ type: 167, community, varbinds: [{ oid: "1.3.6.1.6.3.1.1.4.1.0", value: trapOid }] });

  it("accepts traps only from a monitored device's address with its own community", async () => {
    expect(await handleTrap(v2(`trap-${a.tag}`, "1.3.6.1.6.3.1.1.5.3"), "198.51.100.7")).toMatchObject({ accepted: false, why: expect.stringMatching(/not a monitored/) });
    expect(await handleTrap(v2("public", "1.3.6.1.6.3.1.1.5.3"), trapAddr)).toMatchObject({ accepted: false, why: "wrong community" });
    expect(await handleTrap(v2(undefined, "1.3.6.1.6.3.1.1.5.3"), trapAddr)).toMatchObject({ accepted: false, why: expect.stringMatching(/v3/) });
    expect(await prisma.nmsTrap.count({ where: { organizationId: a.id } })).toBe(0);
  });

  it("a port trap makes the router be polled at once; a BGP trap reads its neighbours; an OLT trap reads its ONUs", async () => {
    await prisma.nmsDevice.update({ where: { id: core.id }, data: { nextPollAt: new Date(Date.now() + 3_600_000) } });
    expect(await handleTrap(v2(`trap-${a.tag}`, "1.3.6.1.6.3.1.1.5.3"), `::ffff:${trapAddr}`)).toMatchObject({ accepted: true, action: "POLL", name: "linkDown" });
    expect((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: core.id } })).nextPollAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await handleTrap(v2(`trap-${a.tag}`, "1.3.6.1.2.1.15.0.2"), trapAddr)).toMatchObject({ action: "NEIGHBORS" });
    expect((await prisma.nmsWorkerState.findUniqueOrThrow({ where: { key: `neighbors.${core.id}` } })).value).toMatch(/^2000-/);
    const olt = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: oltId } });
    expect(await handleTrap(v2(`trap-${a.tag}`, "1.3.6.1.4.1.37950.0.17"), olt.managementIp)).toMatchObject({ action: "ONTS" });
    expect((await prisma.nmsWorkerState.findUniqueOrThrow({ where: { key: `ont.status.${oltId}` } })).value).toMatch(/^2000-/);
  });

  it("a real SNMPv2c trap sent over UDP is received, checked and stored", async () => {
    const port = 21_000 + Math.floor(Math.random() * 2000);
    const received = new Promise<{ accepted: boolean }>((resolve) => {
      const receiver = snmp.createReceiver({ port, address: "127.0.0.1", disableAuthorization: true, includeAuthentication: true }, (error: Error | null, n?: { pdu: TrapPdu; rinfo: { address: string } }) => {
        if (error || !n) return;
        // Over loopback the sender is 127.0.0.1: hand it on as the device's address.
        void handleTrap(n.pdu, trapAddr).then((r) => { receiver.close(); resolve(r); });
      });
      setTimeout(() => {
        const session = snmp.createSession("127.0.0.1", `trap-${a.tag}`, { trapPort: port, version: snmp.Version2c });
        session.trap(snmp.TrapType.LinkDown, [{ oid: "1.3.6.1.2.1.2.2.1.1.7", type: snmp.ObjectType.Integer, value: 7 }], () => session.close());
      }, 200);
    });
    expect(await received).toMatchObject({ accepted: true });
    const t = await prisma.nmsTrap.findFirstOrThrow({ where: { deviceId: core.id }, orderBy: { id: "desc" } });
    expect(t).toMatchObject({ trapOid: "1.3.6.1.6.3.1.1.5.3", name: "linkDown", action: "POLL" });
    expect(t.varbinds).toEqual([{ oid: "1.3.6.1.2.1.2.2.1.1.7", value: "7" }]);
  });
});

describe("the routing screen", () => {
  it("shows the organization's neighbours and traps; the receiver's counters only to the platform operator", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ neighbors: unknown[]; traps: unknown[]; receiver: Record<string, unknown>; devices: Array<{ id: string; v2c: boolean; trapsToday: number }> }>(await routingGet(request("/api/nms/routing")));
    expect(r.body.neighbors).toHaveLength(3);
    expect(r.body.traps.length).toBeGreaterThanOrEqual(4);
    expect(r.body.receiver).not.toHaveProperty("recentRejected");
    expect(r.body.devices.find((d) => d.id === core.id)).toMatchObject({ v2c: true, trapsToday: 3 });
    await signInAs(b.users.ORG_ADMIN);
    const other = await readJson<{ neighbors: unknown[]; traps: unknown[] }>(await routingGet(request("/api/nms/routing")));
    expect(other.body).toMatchObject({ neighbors: [], traps: [] });
  });
});

afterAll(() => clearTrapCache());
