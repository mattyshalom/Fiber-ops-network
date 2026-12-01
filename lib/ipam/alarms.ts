import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { findProblems, routerPools, usedAddresses, type Problem } from "@/lib/ipam/service";

/**
 * IP alarms (2026-12-01): IPAM's serious problems become NOC alarms on the router they involve, so
 * they reach Telegram through the usual alert rules instead of waiting to be noticed on the
 * Problems tab.
 *
 *   IP_CONFLICT  (MAJOR)   two customers on one address, one address on two devices, two MACs on one
 *                          address (ARP / DHCP), DHCP handing out a customer's fixed address
 *   IP_POOL_FULL (WARNING at 90 %, MAJOR when full)   a router's address pool (MikroTik)
 *
 * One alarm per router and type, listing what is wrong; it clears by itself when nothing is left.
 * A problem must last HOLD_MS (30 minutes) before it raises an alarm: addresses move (a DHCP lease
 * given to a new phone while the hourly ARP read still shows the old one) and that is not a conflict.
 * Problems that involve no monitored device (e.g. two subscriptions recorded with one static IP)
 * stay on the Problems tab only. Never opens incidents (not an outage type).
 */

export const HOLD_MS = 30 * 60_000;
const EVERY_MS = 5 * 60_000;
const CONFLICTS = new Set(["TWO_CUSTOMERS", "TWO_DEVICES", "TWO_MACS", "DHCP_ON_FIXED"]);
type AlarmType = "IP_CONFLICT" | "IP_POOL_FULL";

export type Alarmable = { key: string; type: AlarmType; full: boolean; deviceIds: string[]; message: string };

/** The problems that raise alarms. */
export function alarmable(problems: Problem[]): Alarmable[] {
  return problems.flatMap((p): Alarmable[] => {
    if (!p.key || !p.deviceIds?.length) return [];
    if (CONFLICTS.has(p.kind)) return [{ key: p.key, type: "IP_CONFLICT" as const, full: false, deviceIds: p.deviceIds, message: p.message }];
    if (p.kind === "ROUTER_POOL_NEARLY_FULL") return [{ key: p.key, type: "IP_POOL_FULL" as const, full: p.severity === "error", deviceIds: p.deviceIds, message: p.message }];
    return [];
  });
}

/**
 * Since when each problem has been seen (kept between runs), and those seen long enough to alarm.
 * A problem that goes away is forgotten, so coming back starts the wait again.
 */
export function settle(since: Record<string, string>, current: Alarmable[], now: Date) {
  const next: Record<string, string> = {};
  for (const a of current) next[a.key] = since[a.key] ?? now.toISOString();
  const ready = current.filter((a) => now.getTime() - new Date(next[a.key]).getTime() >= HOLD_MS);
  return { since: next, ready };
}

/** What each router's alarm of each type should say now. */
export function desiredAlarms(ready: Alarmable[], deviceNames: Map<string, string>) {
  const by = new Map<string, { deviceId: string; type: AlarmType; items: Alarmable[] }>();
  for (const a of ready) for (const deviceId of a.deviceIds) {
    if (!deviceNames.has(deviceId)) continue;
    const k = `${deviceId}:${a.type}`;
    const g = by.get(k) ?? { deviceId, type: a.type, items: [] };
    if (!g.items.some((x) => x.key === a.key)) g.items.push(a);
    by.set(k, g);
  }
  return [...by.values()].map((g) => {
    const name = deviceNames.get(g.deviceId)!;
    const n = g.items.length;
    const title = g.type === "IP_CONFLICT" ? `${name}: ${n} IP address conflict${n === 1 ? "" : "s"}` : `${name}: ${n} address pool${n === 1 ? "" : "s"} ${g.items.some((i) => i.full) ? "full" : "nearly full"}`;
    const severity = g.type === "IP_CONFLICT" || g.items.some((i) => i.full) ? ("MAJOR" as const) : ("WARNING" as const);
    const detail = g.items.map((i) => i.message).sort().join("\n").slice(0, 2000);
    return { deviceId: g.deviceId, type: g.type, title, severity, detail };
  });
}

async function claim(key: string, now: Date) {
  const due = new Date(now.getTime() - EVERY_MS).toISOString();
  const n = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${now.toISOString()}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < ${due}`;
  return n > 0;
}

/** Work out the organization's IP problems and open, update or clear its IP alarms. Returns how many alarms changed. */
export async function syncIpamAlarms(organizationId: string, now = new Date()) {
  const prefixes = await prisma.ipPrefix.findMany({ where: { organizationId }, select: { id: true, cidr: true, use: true, description: true, siteAssetId: true, vlanId: true, gateway: true, asn: true, announced: true } });
  const [used, pools] = await Promise.all([usedAddresses(organizationId, now), routerPools(organizationId, prefixes)]);
  const current = alarmable(findProblems(prefixes, used, now, pools));
  const stateKey = `ipam.conflicts.${organizationId}`;
  const stored = await prisma.nmsWorkerState.findUnique({ where: { key: stateKey } });
  let since: Record<string, string> = {};
  try { since = stored ? (JSON.parse(stored.value) as Record<string, string>) : {}; } catch { since = {}; }
  const settled = settle(since, current, now);
  await prisma.nmsWorkerState.upsert({ where: { key: stateKey }, create: { key: stateKey, value: JSON.stringify(settled.since) }, update: { value: JSON.stringify(settled.since) } });

  const devices = new Map((await prisma.nmsDevice.findMany({ where: { organizationId }, select: { id: true, name: true } })).map((d) => [d.id, d.name]));
  const desired = desiredAlarms(settled.ready, devices);
  const open = await prisma.nmsAlarm.findMany({ where: { organizationId, type: { in: ["IP_CONFLICT", "IP_POOL_FULL"] }, state: { not: "CLEARED" } } });
  let changes = 0;
  for (const want of desired) {
    const has = open.find((a) => a.deviceId === want.deviceId && a.type === want.type);
    if (has) {
      if (has.title !== want.title || has.detail !== want.detail || has.severity !== want.severity) {
        await prisma.nmsAlarm.update({ where: { id: has.id }, data: { title: want.title, detail: want.detail, severity: want.severity, lastSeenAt: now } });
        changes++;
      }
      continue;
    }
    await prisma.$transaction(async (tx) => {
      const alarm = await tx.nmsAlarm.create({ data: { organizationId, deviceId: want.deviceId, type: want.type, severity: want.severity, title: want.title, detail: want.detail, openedAt: now, lastSeenAt: now } });
      await tx.nmsAlarmEvent.create({ data: { organizationId, alarmId: alarm.id, kind: "OPENED", at: now } });
    });
    changes++;
  }
  for (const a of open) {
    if (desired.some((w) => w.deviceId === a.deviceId && w.type === a.type)) continue;
    await prisma.$transaction([
      prisma.nmsAlarm.update({ where: { id: a.id }, data: { state: "CLEARED", clearedAt: now } }),
      prisma.nmsAlarmEvent.create({ data: { organizationId, alarmId: a.id, kind: "CLEARED", at: now, note: a.type === "IP_CONFLICT" ? "No IP address conflict left." : "The address pools have room again." } }),
    ]);
    changes++;
  }
  return { problems: current.length, alarming: settled.ready.length, changes };
}

/** The poller's pass: every organization with monitoring, every 5 minutes. */
export async function runIpamAlarmCycle(now = new Date()) {
  const orgs = await prisma.organization.findMany({ where: moduleWhere("monitoring"), select: { id: true, name: true } });
  const results: Array<{ organization: string; problems: number; alarming: number; changes: number }> = [];
  for (const o of orgs) {
    if (!(await claim(`ipam.alarms.${o.id}`, now))) continue;
    results.push({ organization: o.name, ...(await syncIpamAlarms(o.id, now)) });
  }
  return results;
}
