import { WEAK_DBM } from "@/lib/billing/connection-check";
import { alarmSelect, SEVERITY_ORDER } from "@/lib/nms/alarm-views";
import { prisma } from "@/lib/prisma";

/**
 * Everything the NOC wall shows, in one read (docs/p11-modules.md §8): device and alarm counts, the
 * alarm board, devices not up, PON health per OLT port, the busiest ports now, handover notes.
 */
export async function nocWall(organizationId: string) {
  const [devices, alarms, onts, ports, notes] = await Promise.all([
    prisma.nmsDevice.findMany({ where: { organizationId, enabled: true }, select: { id: true, name: true, kind: true, state: true, stateSince: true, lastError: true, managementIp: true }, orderBy: { name: "asc" } }),
    prisma.nmsAlarm.findMany({ where: { organizationId, state: { not: "CLEARED" }, suppressedReason: null }, select: alarmSelect }),
    prisma.nmsOnt.groupBy({ by: ["deviceId", "ponIfIndex", "status"], where: { organizationId, status: { not: "REMOVED" } }, _count: { _all: true } }),
    prisma.nmsInterface.findMany({ where: { organizationId, monitored: true, speedMbps: { gt: 0 }, operStatus: "up" }, select: { id: true, name: true, alias: true, speedMbps: true, inBps: true, outBps: true, device: { select: { id: true, name: true } } } }),
    prisma.nmsHandoverNote.findMany({ where: { organizationId }, orderBy: { createdAt: "desc" }, take: 6, select: { id: true, body: true, createdAt: true, author: { select: { displayName: true } } } }),
  ]);
  const weak = await prisma.nmsOnt.groupBy({ by: ["deviceId", "ponIfIndex"], where: { organizationId, status: "ONLINE", rxDbm: { lte: WEAK_DBM } }, _count: { _all: true } });

  alarms.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.openedAt.getTime() - b.openedAt.getTime());
  const alarmCounts = { CRITICAL: 0, MAJOR: 0, MINOR: 0, WARNING: 0 };
  for (const a of alarms) alarmCounts[a.severity] += 1;
  const deviceCounts = { UP: 0, DOWN: 0, DEGRADED: 0, UNKNOWN: 0 } as Record<string, number>;
  for (const d of devices) deviceCounts[d.state] = (deviceCounts[d.state] ?? 0) + 1;

  // PON health: one row per OLT port with ONTs.
  const names = new Map(devices.map((d) => [d.id, d.name]));
  const ponPortNames = new Map((await prisma.nmsInterface.findMany({
    where: { organizationId, deviceId: { in: [...new Set(onts.map((o) => o.deviceId))] } }, select: { deviceId: true, ifIndex: true, name: true },
  })).map((p) => [`${p.deviceId}:${p.ifIndex}`, p.name]));
  const pons = new Map<string, { olt: string; pon: string; online: number; offline: number; weak: number }>();
  for (const g of onts) {
    const key = `${g.deviceId}:${g.ponIfIndex}`;
    const row = pons.get(key) ?? { olt: names.get(g.deviceId) ?? "OLT", pon: ponPortNames.get(key) ?? `PON ${g.ponIfIndex}`, online: 0, offline: 0, weak: 0 };
    if (g.status === "ONLINE") row.online += g._count._all; else if (g.status === "OFFLINE") row.offline += g._count._all;
    pons.set(key, row);
  }
  for (const w of weak) { const row = pons.get(`${w.deviceId}:${w.ponIfIndex}`); if (row) row.weak += w._count._all; }
  const ponRows = [...pons.values()].sort((a, b) => b.offline - a.offline || b.weak - a.weak || a.olt.localeCompare(b.olt) || a.pon.localeCompare(b.pon, undefined, { numeric: true }));

  const busiest = ports.map((p) => {
    const bps = Math.max(p.inBps ?? 0, p.outBps ?? 0);
    return { id: p.id, deviceId: p.device.id, device: p.device.name, name: p.alias || p.name, speedMbps: p.speedMbps!, inBps: p.inBps ?? 0, outBps: p.outBps ?? 0, pct: Math.round((bps / (p.speedMbps! * 1e6)) * 1000) / 10 };
  }).sort((a, b) => b.pct - a.pct).slice(0, 8);

  return {
    at: new Date().toISOString(),
    deviceCounts, alarmCounts,
    onts: { online: ponRows.reduce((n, r) => n + r.online, 0), offline: ponRows.reduce((n, r) => n + r.offline, 0), weak: ponRows.reduce((n, r) => n + r.weak, 0) },
    alarms: alarms.slice(0, 30).map((a) => ({ id: a.id, deviceId: a.deviceId, interfaceId: a.interfaceId, severity: a.severity, state: a.state, title: a.title, openedAt: a.openedAt, device: a.device.name, port: a.interface?.alias || a.interface?.name || null, acknowledgedBy: a.acknowledgedBy?.displayName ?? null, children: a._count.childAlarms })),
    notUp: devices.filter((d) => d.state !== "UP").map((d) => ({ id: d.id, name: d.name, kind: d.kind, state: d.state, since: d.stateSince, error: d.lastError })),
    pons: ponRows.slice(0, 24),
    busiest,
    notes: notes.map((n) => ({ id: n.id, body: n.body, at: n.createdAt, by: n.author?.displayName ?? null })),
  };
}
