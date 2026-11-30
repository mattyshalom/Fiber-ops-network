import type { Prisma } from "@prisma/client";
import { decryptCredentials } from "@/lib/nms/credentials";
import { readNeighborsNow } from "@/lib/nms/neighbors";
import { prisma } from "@/lib/prisma";

/**
 * SNMP traps (docs/p13-operations-platform-plan.md T8). The trap receiver (scripts/nms-traps.ts)
 * hands each trap here. A trap is accepted only from a monitored device's management address with
 * that device's own SNMPv2c community; anything else is counted and dropped. Traps do not set
 * state themselves: they make FiberOps read the device at once, so ONU losses on an OLT show in
 * seconds instead of at the next scheduled read, and a port or BGP / OSPF change at once.
 */

const SNMP_TRAP_OID = "1.3.6.1.6.3.1.1.4.1.0";
const SYS_UPTIME = "1.3.6.1.2.1.1.3.0";

export const TRAP_NAMES: Record<string, string> = {
  "1.3.6.1.6.3.1.1.5.1": "coldStart", "1.3.6.1.6.3.1.1.5.2": "warmStart", "1.3.6.1.6.3.1.1.5.3": "linkDown", "1.3.6.1.6.3.1.1.5.4": "linkUp",
  "1.3.6.1.6.3.1.1.5.5": "authenticationFailure", "1.3.6.1.2.1.15.7.1": "bgpEstablished", "1.3.6.1.2.1.15.7.2": "bgpBackwardTransition",
  "1.3.6.1.2.1.15.0.1": "bgpEstablishedNotification", "1.3.6.1.2.1.15.0.2": "bgpBackwardTransNotification",
  "1.3.6.1.2.1.14.16.2.2": "ospfNbrStateChange", "1.3.6.1.2.1.14.16.2.1": "ospfVirtIfStateChange",
};

type Varbind = { oid: string; type?: number; value: unknown };
export type TrapPdu = { type: number; varbinds?: Varbind[]; community?: string; enterprise?: string; generic?: number; specific?: number };
export type Decoded = { trapOid: string; name: string | null; varbinds: Array<{ oid: string; value: string }> };

const show = (v: unknown) => (Buffer.isBuffer(v) ? (/^[\x20-\x7e]*$/.test(v.toString("latin1")) ? v.toString("latin1") : v.toString("hex")) : v === null || v === undefined ? "" : String(v)).slice(0, 200);

/** The trap's OID and values: SNMPv2 from snmpTrapOID.0; SNMPv1 converted as RFC 3584 §3.1 says. */
export function decodeTrap(pdu: TrapPdu): Decoded {
  const vbs = pdu.varbinds ?? [];
  let trapOid = String(vbs.find((v) => v.oid === SNMP_TRAP_OID)?.value ?? "");
  if (!trapOid && pdu.enterprise !== undefined && pdu.generic !== undefined) {
    trapOid = pdu.generic < 6 ? `1.3.6.1.6.3.1.1.5.${pdu.generic + 1}` : `${pdu.enterprise}.0.${pdu.specific ?? 0}`;
  }
  return {
    trapOid: trapOid || "unknown",
    name: TRAP_NAMES[trapOid] ?? null,
    varbinds: vbs.filter((v) => v.oid !== SNMP_TRAP_OID && v.oid !== SYS_UPTIME).slice(0, 20).map((v) => ({ oid: v.oid, value: show(v.value) })),
  };
}

/** What a trap makes FiberOps do. */
export function trapAction(kind: string, d: Decoded): "ONTS" | "NEIGHBORS" | "POLL" | "NONE" {
  if (/^1\.3\.6\.1\.2\.1\.1[45]\./.test(d.trapOid)) return "NEIGHBORS";
  // Any trap from an OLT: its ONU status is read at once (vendors send ONU LOS / dying gasp / online
  // under their own OIDs; reading the status is right whatever the trap).
  if (kind === "OLT") return "ONTS";
  if (d.name === "authenticationFailure") return "NONE";
  return "POLL";
}

export type TrapStats = { port: number; startedAt: string; lastAt: string | null; accepted: number; rejected: number; recentRejected: Array<{ address: string; at: string; why: string }> };
const STATS_KEY = "traps.status";

export async function readTrapStats(): Promise<TrapStats | null> {
  const row = await prisma.nmsWorkerState.findUnique({ where: { key: STATS_KEY } });
  try { return row ? (JSON.parse(row.value) as TrapStats) : null; } catch { return null; }
}
export async function saveTrapStats(stats: TrapStats) {
  await prisma.nmsWorkerState.upsert({ where: { key: STATS_KEY }, create: { key: STATS_KEY, value: JSON.stringify(stats) }, update: { value: JSON.stringify(stats) } });
}

/** Devices FiberOps knows by address, with their v2c community, cached for a minute. */
let cache: { at: number; byAddress: Map<string, Array<{ id: string; organizationId: string; kind: string; community: string | null }>> } | null = null;
async function devicesAt(address: string, now: number) {
  if (!cache || now - cache.at > 60_000) {
    const rows = await prisma.nmsDevice.findMany({ where: { enabled: true, snmpCredentials: { not: null } }, select: { id: true, organizationId: true, kind: true, managementIp: true, snmpCredentials: true } });
    const byAddress = new Map<string, Array<{ id: string; organizationId: string; kind: string; community: string | null }>>();
    for (const r of rows) {
      let community: string | null = null;
      try { const c = decryptCredentials(r.snmpCredentials!); community = c.version === "V2C" ? c.community : null; } catch { /* unreadable: never matches */ }
      const list = byAddress.get(r.managementIp) ?? []; list.push({ id: r.id, organizationId: r.organizationId, kind: r.kind, community }); byAddress.set(r.managementIp, list);
    }
    cache = { at: now, byAddress };
  }
  return cache.byAddress.get(address) ?? [];
}
export const clearTrapCache = () => { cache = null; };

/** Handle one received trap. Returns what happened, for the receiver's log and counters. */
export async function handleTrap(pdu: TrapPdu, from: string, now = new Date()): Promise<{ accepted: boolean; why?: string; deviceId?: string; action?: string; name?: string | null }> {
  const address = from.replace(/^::ffff:/, "");
  const candidates = await devicesAt(address, now.getTime());
  if (!candidates.length) return { accepted: false, why: "not a monitored device's address" };
  if (pdu.community === undefined) return { accepted: false, why: "SNMPv3 traps are not accepted yet; send v2c" };
  const device = candidates.find((c) => c.community !== null && c.community === pdu.community);
  if (!device) return { accepted: false, why: "wrong community" };
  const decoded = decodeTrap(pdu);
  const action = trapAction(device.kind, decoded);
  await prisma.nmsTrap.create({ data: { organizationId: device.organizationId, deviceId: device.id, receivedAt: now, trapOid: decoded.trapOid.slice(0, 200), name: decoded.name, action, varbinds: decoded.varbinds as unknown as Prisma.InputJsonValue } });
  if (action === "POLL") await prisma.nmsDevice.update({ where: { id: device.id }, data: { nextPollAt: now } });
  if (action === "ONTS") await prisma.nmsWorkerState.updateMany({ where: { key: `ont.status.${device.id}` }, data: { value: "2000-01-01T00:00:00.000Z" } });
  if (action === "NEIGHBORS") await readNeighborsNow(device.id);
  return { accepted: true, deviceId: device.id, action, name: decoded.name };
}

/** Traps are kept 30 days. */
export async function pruneTraps(now = new Date()) {
  return (await prisma.nmsTrap.deleteMany({ where: { receivedAt: { lt: new Date(now.getTime() - 30 * 86_400_000) } } })).count;
}
