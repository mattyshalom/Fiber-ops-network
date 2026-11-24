import { publish } from "@/lib/nms/live";
import { prisma } from "@/lib/prisma";

/**
 * Grouped ONT alarms (docs/p7-nms.md §27). Single ONTs going offline are normal
 * (customers switch off, move, stop paying), so they raise nothing. What matters
 * is a burst: several ONTs on one PON port dropping within a short time.
 *
 *   PON_LOS    ≥ 3 ONTs lost signal within 30 minutes → fibre fault on that PON
 *              (feeder, splitter or the port); CRITICAL when ≥ 16 or half the port.
 *   PON_POWER  ≥ 3 ONTs sent a dying gasp within 30 minutes → power outage in the
 *              area, not a fibre fault (MINOR; MAJOR when ≥ 16).
 *
 * The alarm counts every ONT on the port still offline for that reason (within
 * 24 h), and clears when fewer than 3 of a burst remain offline.
 */

export const ONT_ALARM = { minOnts: 3, burstMinutes: 30, lookbackHours: 24, criticalOnts: 16 };
export type OntAlarmType = "PON_LOS" | "PON_POWER";
export type OntForAlarm = { ponIfIndex: number; status: string; lastDownCause: string | null; lastWentOfflineAt: Date | null; customer: { accountRef: string } | null };
export type PonAlarm = { pon: number; type: OntAlarmType; count: number; burst: number; total: number; customers: string[]; firstAt: Date; severity: "CRITICAL" | "MAJOR" | "MINOR" };

/** The largest number of times that fall within `windowMs` of each other. */
export function largestBurst(times: number[], windowMs: number) {
  const t = [...times].sort((a, b) => a - b);
  let best = 0; let start = 0;
  for (let end = 0; end < t.length; end++) {
    while (t[end] - t[start] > windowMs) start++;
    best = Math.max(best, end - start + 1);
  }
  return best;
}

/** Which PON ports need an alarm, and for what. Pure. */
export function ponAlarms(onts: OntForAlarm[], now: Date, opts = ONT_ALARM): PonAlarm[] {
  const since = now.getTime() - opts.lookbackHours * 3_600_000;
  const byPon = new Map<number, OntForAlarm[]>();
  for (const o of onts) { if (o.status === "REMOVED") continue; const list = byPon.get(o.ponIfIndex) ?? []; list.push(o); byPon.set(o.ponIfIndex, list); }
  const out: PonAlarm[] = [];
  for (const [pon, list] of byPon) {
    for (const [type, cause] of [["PON_LOS", "LOS"], ["PON_POWER", "DYING_GASP"]] as const) {
      const affected = list.filter((o) => o.status === "OFFLINE" && o.lastDownCause === cause && o.lastWentOfflineAt && o.lastWentOfflineAt.getTime() >= since);
      const burst = largestBurst(affected.map((o) => o.lastWentOfflineAt!.getTime()), opts.burstMinutes * 60_000);
      if (burst < opts.minOnts) continue;
      const big = affected.length >= opts.criticalOnts || affected.length * 2 >= list.length;
      out.push({ pon, type, count: affected.length, burst, total: list.length,
        customers: affected.flatMap((o) => (o.customer ? [o.customer.accountRef] : [])).sort(),
        firstAt: new Date(Math.min(...affected.map((o) => o.lastWentOfflineAt!.getTime()))),
        severity: type === "PON_LOS" ? (big ? "CRITICAL" : "MAJOR") : (affected.length >= opts.criticalOnts ? "MAJOR" : "MINOR") });
    }
  }
  return out;
}

export function alarmText(a: PonAlarm, portName: string) {
  const who = a.customers.length ? ` Customers: ${a.customers.slice(0, 15).join(", ")}${a.customers.length > 15 ? ` and ${a.customers.length - 15} more` : ""}.` : "";
  return a.type === "PON_LOS"
    ? { title: `${portName}: ${a.count} ONTs lost signal (fibre)`, detail: `${a.count} of ${a.total} ONTs on this PON port are offline with loss of signal (${a.burst} within ${ONT_ALARM.burstMinutes} min): a fibre fault on the feeder or a splitter, or the PON port.${who}` }
    : { title: `${portName}: ${a.count} customers lost power`, detail: `${a.count} of ${a.total} ONTs on this PON port sent a dying gasp (${a.burst} within ${ONT_ALARM.burstMinutes} min): probably a power outage in the area, not a fibre fault.${who}` };
}

/** Open, update and clear the device's PON alarms to match its ONTs now. */
export async function syncOntAlarms(device: { id: string; organizationId: string }, now = new Date()) {
  const [onts, ports, open] = await Promise.all([
    prisma.nmsOnt.findMany({ where: { deviceId: device.id, status: { not: "REMOVED" } }, select: { ponIfIndex: true, status: true, lastDownCause: true, lastWentOfflineAt: true, customer: { select: { accountRef: true } } } }),
    prisma.nmsInterface.findMany({ where: { deviceId: device.id }, select: { id: true, ifIndex: true, name: true } }),
    prisma.nmsAlarm.findMany({ where: { deviceId: device.id, type: { in: ["PON_LOS", "PON_POWER"] }, state: { not: "CLEARED" } } }),
  ]);
  const portBy = new Map(ports.map((p) => [p.ifIndex, p]));
  const desired = ponAlarms(onts, now).flatMap((a) => { const p = portBy.get(a.pon); return p ? [{ ...a, interfaceId: p.id, ...alarmText(a, p.name) }] : []; });
  const openBy = new Map(open.map((a) => [`${a.type}:${a.interfaceId}`, a]));
  let changed = 0;
  await prisma.$transaction(async (tx) => {
    for (const d of desired) {
      const key = `${d.type}:${d.interfaceId}`;
      const existing = openBy.get(key);
      if (existing) {
        await tx.nmsAlarm.update({ where: { id: existing.id }, data: { lastSeenAt: now, title: d.title, detail: d.detail, severity: d.severity } });
        openBy.delete(key);
      } else {
        const created = await tx.nmsAlarm.create({ data: { organizationId: device.organizationId, deviceId: device.id, interfaceId: d.interfaceId, type: d.type, severity: d.severity, title: d.title, detail: d.detail, openedAt: now, lastSeenAt: now } });
        await tx.nmsAlarmEvent.create({ data: { organizationId: device.organizationId, alarmId: created.id, kind: "OPENED", at: now } });
        changed++;
      }
    }
    for (const a of openBy.values()) {
      await tx.nmsAlarm.update({ where: { id: a.id }, data: { state: "CLEARED", clearedAt: now } });
      await tx.nmsAlarmEvent.create({ data: { organizationId: device.organizationId, alarmId: a.id, kind: "CLEARED", at: now, note: "Most of the ONTs are back online." } });
      changed++;
    }
  }, { timeout: 30_000 });
  if (changed) await publish([device.organizationId], "alarm").catch(() => undefined);
  return changed;
}

/** ONTs behind a PON alarm (for its impact view and incident draft). */
export async function ontsBehindAlarm(alarm: { deviceId: string; interfaceId: string | null; type: string; openedAt: Date }) {
  if (!alarm.interfaceId || (alarm.type !== "PON_LOS" && alarm.type !== "PON_POWER")) return [];
  const port = await prisma.nmsInterface.findUnique({ where: { id: alarm.interfaceId }, select: { ifIndex: true } });
  if (!port) return [];
  return prisma.nmsOnt.findMany({
    where: { deviceId: alarm.deviceId, ponIfIndex: port.ifIndex, status: "OFFLINE", lastDownCause: alarm.type === "PON_LOS" ? "LOS" : "DYING_GASP",
      lastWentOfflineAt: { gte: new Date(alarm.openedAt.getTime() - ONT_ALARM.lookbackHours * 3_600_000) } },
    select: { id: true, ontId: true, serial: true, customer: { select: { id: true, accountRef: true, name: true, status: true } } },
  });
}
