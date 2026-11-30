import { decryptCredentials } from "@/lib/nms/credentials";
import { openSession } from "@/lib/nms/snmp";
import { walkSubtree, type Session } from "@/lib/nms/snmp-walk";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Routing neighbours (docs/p13-operations-platform-plan.md T8), from the standard MIBs, reads only:
 *   BGP   BGP4-MIB bgpPeerTable 1.3.6.1.2.1.15.3.1 (state, admin status, remote AS, last error,
 *         time established), indexed by the peer's IPv4 address.
 *   OSPF  OSPF-MIB ospfNbrTable 1.3.6.1.2.1.14.10.1 (state, router id), indexed by address.
 * Read every minute on routers that list neighbours; every 30 minutes on those that do not (most
 * switches, or routers without BGP / OSPF), so absent tables cost little.
 * A neighbour that was up and is no longer (BGP not established, OSPF below 2-Way, or no longer
 * listed) raises one MAJOR alarm per router and protocol, listing every such neighbour; an
 * administratively stopped BGP peer is not alarmed.
 */

export const BGP_PEER = "1.3.6.1.2.1.15.3.1";
export const BGP_COLUMNS = { state: 2, admin: 3, remoteAddr: 7, remoteAs: 9, lastError: 14, established: 16 } as const;
export const OSPF_NBR = "1.3.6.1.2.1.14.10.1";
export const OSPF_COLUMNS = { address: 1, routerId: 3, state: 6 } as const;

export const BGP_STATES = ["", "idle", "connect", "active", "opensent", "openconfirm", "established"];
export const OSPF_STATES = ["", "down", "attempt", "init", "twoWay", "exchangeStart", "exchange", "loading", "full"];

export type Neighbor = { protocol: "BGP" | "OSPF"; peer: string; state: string; remoteAs: bigint | null; routerId: string | null; adminDown: boolean; establishedSec: number | null; lastError: string | null };
type Rows = Map<string, Map<number, unknown>>;

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : Buffer.isBuffer(v) && v.length <= 6 ? v.readUIntBE(0, v.length) : Number.NaN);
const ip = (v: unknown, fallback: string) => (Buffer.isBuffer(v) && v.length === 4 ? [...v].join(".") : typeof v === "string" && /^\d+\.\d+\.\d+\.\d+$/.test(v) ? v : fallback);

/** Healthy: BGP established; OSPF two-way or better (DROther neighbours stay at two-way). */
export const neighborUp = (n: Pick<Neighbor, "protocol" | "state">) => (n.protocol === "BGP" ? n.state === "established" : ["twoWay", "exchangeStart", "exchange", "loading", "full"].includes(n.state));

/** BGP peers from bgpPeerTable rows (index = the peer's address). */
export function parseBgp(rows: Rows): Neighbor[] {
  return [...rows.entries()].map(([index, c]) => {
    const state = BGP_STATES[num(c.get(BGP_COLUMNS.state))] || "unknown";
    const err = c.get(BGP_COLUMNS.lastError);
    // bgpPeerLastError is two bytes: error code and subcode; 0 0 = none.
    const lastError = Buffer.isBuffer(err) && err.length === 2 && (err[0] || err[1]) ? `code ${err[0]}/${err[1]}` : null;
    const as = num(c.get(BGP_COLUMNS.remoteAs));
    const est = num(c.get(BGP_COLUMNS.established));
    return { protocol: "BGP" as const, peer: ip(c.get(BGP_COLUMNS.remoteAddr), index), state, remoteAs: Number.isFinite(as) ? BigInt(as) : null, routerId: null,
      adminDown: num(c.get(BGP_COLUMNS.admin)) === 1, establishedSec: Number.isFinite(est) ? est : null, lastError };
  });
}

/** OSPF neighbours from ospfNbrTable rows (index = address.addressLessIndex). */
export function parseOspf(rows: Rows): Neighbor[] {
  return [...rows.entries()].map(([index, c]) => ({
    protocol: "OSPF" as const, peer: ip(c.get(OSPF_COLUMNS.address), index.split(".").slice(0, 4).join(".")), state: OSPF_STATES[num(c.get(OSPF_COLUMNS.state))] || "unknown",
    remoteAs: null, routerId: ip(c.get(OSPF_COLUMNS.routerId), "") || null, adminDown: false, establishedSec: null, lastError: null,
  }));
}

async function walkTable(s: Session, root: string, columns: number[]) {
  const rows: Rows = new Map();
  for (const c of columns) {
    const prefix = `${root}.${c}.`;
    const r = await walkSubtree(s, `${root}.${c}`, (vb) => {
      const index = vb.oid.startsWith(prefix) ? vb.oid.slice(prefix.length) : null;
      if (!index) return;
      const row = rows.get(index) ?? new Map<number, unknown>(); row.set(c, vb.value); rows.set(index, row);
    }, { maxRows: 5000 });
    if (!r.complete) return { rows, complete: false, error: r.error };
    if (c === columns[0] && r.rows === 0) break;
  }
  return { rows, complete: true, error: null as string | null };
}

type Device = { id: string; organizationId: string; name: string };

/** Read both tables and store what changed. Returns the neighbours seen and the alarm changes. */
export async function readNeighbors(d: Device, s: Session, now = new Date()) {
  const bgp = await walkTable(s, BGP_PEER, Object.values(BGP_COLUMNS));
  const ospf = await walkTable(s, OSPF_NBR, Object.values(OSPF_COLUMNS));
  if (!bgp.complete || !ospf.complete) return { neighbors: 0, complete: false, error: bgp.error ?? ospf.error, alarms: 0 };
  const seen = [...parseBgp(bgp.rows), ...parseOspf(ospf.rows)];
  const known = await prisma.nmsNeighbor.findMany({ where: { deviceId: d.id } });
  const key = (n: { protocol: string; peer: string }) => `${n.protocol}:${n.peer}`;
  const byKey = new Map(known.map((k) => [key(k), k]));
  for (const n of seen) {
    const was = byKey.get(key(n));
    const up = neighborUp(n);
    const data = { state: n.state, remoteAs: n.remoteAs, routerId: n.routerId, adminDown: n.adminDown, establishedSec: n.establishedSec, lastError: n.lastError, seenAt: now, ...(up ? { everUp: true } : {}) };
    if (!was) await prisma.nmsNeighbor.create({ data: { organizationId: d.organizationId, deviceId: d.id, protocol: n.protocol, peer: n.peer, stateSince: now, ...data } });
    else await prisma.nmsNeighbor.update({ where: { id: was.id }, data: { ...data, ...(was.state !== n.state ? { stateSince: now } : {}) } });
  }
  // Listed before, not any more: OSPF forgets dead neighbours; BGP peers removed from the config.
  const present = new Set(seen.map(key));
  const gone = known.filter((k) => !present.has(key(k)) && k.state !== "gone");
  if (gone.length) await prisma.nmsNeighbor.updateMany({ where: { id: { in: gone.map((g) => g.id) } }, data: { state: "gone", stateSince: now } });
  // Gone for a week and never coming back: forget it.
  await prisma.nmsNeighbor.deleteMany({ where: { deviceId: d.id, state: "gone", stateSince: { lt: new Date(now.getTime() - 7 * 86_400_000) } } });
  const alarms = await syncNeighborAlarms(d, now);
  return { neighbors: seen.length, complete: true, error: null, alarms };
}

const ALARM_TYPE = { BGP: "BGP_PEER_DOWN", OSPF: "OSPF_NEIGHBOR_DOWN" } as const;

/** One MAJOR alarm per router and protocol while a neighbour that was up is not. */
export async function syncNeighborAlarms(d: Device, now = new Date()) {
  let changes = 0;
  const rows = await prisma.nmsNeighbor.findMany({ where: { deviceId: d.id, everUp: true, adminDown: false }, orderBy: { peer: "asc" } });
  for (const protocol of ["BGP", "OSPF"] as const) {
    const down = rows.filter((r) => r.protocol === protocol && !neighborUp(r as { protocol: "BGP" | "OSPF"; state: string }));
    const type = ALARM_TYPE[protocol];
    const open = await prisma.nmsAlarm.findFirst({ where: { deviceId: d.id, type, state: { not: "CLEARED" } } });
    if (!down.length) {
      if (open) {
        await prisma.$transaction([
          prisma.nmsAlarm.update({ where: { id: open.id }, data: { state: "CLEARED", clearedAt: now } }),
          prisma.nmsAlarmEvent.create({ data: { organizationId: d.organizationId, alarmId: open.id, kind: "CLEARED", at: now, note: `All ${protocol} neighbours are up.` } }),
        ]);
        changes++;
      }
      continue;
    }
    const list = down.map((n) => `${n.peer}${n.remoteAs !== null ? ` (AS ${n.remoteAs})` : ""} ${n.state}`).join(", ");
    const title = `${d.name}: ${down.length} ${protocol} ${protocol === "BGP" ? "peer" : "neighbour"}${down.length === 1 ? "" : "s"} down`;
    if (open) {
      if (open.title !== title || open.detail !== list) { await prisma.nmsAlarm.update({ where: { id: open.id }, data: { title, detail: list.slice(0, 500), lastSeenAt: now } }); changes++; }
      continue;
    }
    await prisma.$transaction(async (tx) => {
      const alarm = await tx.nmsAlarm.create({ data: { organizationId: d.organizationId, deviceId: d.id, type, severity: "MAJOR", title, detail: list.slice(0, 500), openedAt: now, lastSeenAt: now } });
      await tx.nmsAlarmEvent.create({ data: { organizationId: d.organizationId, alarmId: alarm.id, kind: "OPENED", at: now } });
    });
    changes++;
  }
  return changes;
}

/** Read neighbours at once (a BGP / OSPF trap, or "Read now"). */
export async function readNeighborsNow(deviceId: string) {
  const key = `neighbors.${deviceId}`;
  await prisma.nmsWorkerState.upsert({ where: { key }, create: { key, value: "2000-01-01T00:00:00.000Z" }, update: { value: "2000-01-01T00:00:00.000Z" } });
}

/** One pass (poller, every 20 s): routers that are up with SNMP and are due. */
export async function runNeighborCycle(now = new Date()) {
  const devices = await prisma.nmsDevice.findMany({ where: { enabled: true, kind: { in: ["ROUTER", "SWITCH", "OTHER"] }, state: { in: ["UP", "DEGRADED"] }, snmpCredentials: { not: null }, organization: moduleWhere("monitoring") },
    select: { id: true, organizationId: true, name: true, managementIp: true, snmpPort: true, snmpCredentials: true, _count: { select: { neighbors: true } } } });
  const results = [];
  for (const d of devices) {
    const every = d._count.neighbors ? 60_000 : 30 * 60_000;
    const key = `neighbors.${d.id}`;
    const due = new Date(now.getTime() - every).toISOString();
    const n = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${now.toISOString()}, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < ${due}`;
    if (!n) continue;
    const s = openSession({ address: d.managementIp, port: d.snmpPort, credentials: decryptCredentials(d.snmpCredentials!), timeoutMs: 5000, retries: 1 });
    try { results.push({ device: d.name, ...(await readNeighbors(d, s, now)) }); } finally { s.close(); }
  }
  return results;
}
