import { z } from "zod";
import { publish } from "@/lib/nms/live";
import { parseIpv4 } from "@/lib/nms/net";
import { ping, type PingResult } from "@/lib/nms/ping";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Ping watch (docs/p12-noc.md §12): IP addresses the NOC wants on the wall — customers' addresses and
 * special services or devices that are not set up as monitored devices. Each is pinged every
 * PING_WATCH_INTERVAL_SEC with a short burst; DOWN after two failed checks in a row (no flapping on one
 * lost burst), UP again on the first reply. Every change is kept as an event.
 */
export const PING_ICONS = [
  "home", "building", "server", "router", "switch", "olt", "wifi", "tower", "link", "camera", "phone", "firewall", "globe", "power", "database", "monitor",
] as const;
export type PingIcon = (typeof PING_ICONS)[number];
export const MAX_PING_TARGETS = 300;
export const PING_WATCH_INTERVAL_SEC = 30;
const DOWN_AFTER = 2;

/** IPv4 addresses that make sense to ping from the NOC: not "this host", loopback, multicast or broadcast. */
export function pingableAddress(value: string): string | null {
  const address = value.trim();
  const n = parseIpv4(address);
  if (n === null) return null;
  const first = n >>> 24;
  if (first === 0 || first === 127 || first >= 224) return null; // 0/8, loopback, multicast, reserved and 255.255.255.255
  return address;
}

export const targetSchema = z.object({
  name: z.string().trim().min(2, "Name it (e.g. Ada Obi home, Bank branch link).").max(60),
  address: z.string().trim().transform((v, ctx) => {
    const ok = pingableAddress(v);
    if (!ok) ctx.addIssue({ code: "custom", message: "Enter an IPv4 address (not loopback, multicast or broadcast)." });
    return ok ?? v;
  }),
  icon: z.enum(PING_ICONS).default("server"),
  group: z.string().trim().max(40).nullable().optional().transform((v) => v || null),
  customerId: z.uuid().nullable().optional(),
  enabled: z.boolean().optional(),
}).strict();
export const targetUpdateSchema = targetSchema.partial().strict();

export class PingWatchError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const listSelect = {
  id: true, name: true, address: true, icon: true, group: true, enabled: true, state: true, stateSince: true, lastRttMs: true, lastLossPct: true,
  lastCheckedAt: true, createdAt: true, customer: { select: { id: true, accountRef: true, name: true } },
} as const;

/** The organization's addresses: down first, then by group and name. */
export async function listTargets(organizationId: string) {
  const rows = await prisma.nmsPingTarget.findMany({ where: { organizationId }, select: listSelect });
  const rank: Record<string, number> = { DOWN: 0, UNKNOWN: 1, UP: 2 };
  return rows.sort((a, b) => Number(a.enabled === false) - Number(b.enabled === false) || (rank[a.state] ?? 3) - (rank[b.state] ?? 3)
    || Number(a.group === null) - Number(b.group === null) || (a.group ?? "").localeCompare(b.group ?? "") || a.name.localeCompare(b.name));
}

async function checkCustomer(organizationId: string, customerId: string | null | undefined) {
  if (!customerId) return;
  if (!(await prisma.customer.findFirst({ where: { id: customerId, organizationId }, select: { id: true } }))) throw new PingWatchError("Customer not found.", 404);
}
const audit = (organizationId: string, actorId: string, action: string, id: string, label: string) =>
  prisma.auditEvent.create({ data: { organizationId, actorId, action, entityType: "NmsPingTarget", entityId: id, details: { label } } });

export async function createTarget(organizationId: string, actorId: string, input: z.infer<typeof targetSchema>) {
  if (await prisma.nmsPingTarget.count({ where: { organizationId } }) >= MAX_PING_TARGETS) throw new PingWatchError(`At most ${MAX_PING_TARGETS} addresses in ping watch.`, 409);
  if (await prisma.nmsPingTarget.findFirst({ where: { organizationId, address: input.address }, select: { id: true } })) throw new PingWatchError("That address is already in ping watch.", 409);
  await checkCustomer(organizationId, input.customerId);
  const t = await prisma.nmsPingTarget.create({ data: { organizationId, createdById: actorId, name: input.name, address: input.address, icon: input.icon, group: input.group ?? null, customerId: input.customerId ?? null, enabled: input.enabled ?? true }, select: { id: true } });
  await audit(organizationId, actorId, "NMS_PING_TARGET_ADDED", t.id, `Ping watch: ${input.name} (${input.address}) added`);
  return t;
}

export async function updateTarget(organizationId: string, actorId: string, id: string, input: z.infer<typeof targetUpdateSchema>) {
  const t = await prisma.nmsPingTarget.findFirst({ where: { id, organizationId }, select: { id: true, name: true, address: true } });
  if (!t) throw new PingWatchError("Address not found.", 404);
  if (input.address && input.address !== t.address && await prisma.nmsPingTarget.findFirst({ where: { organizationId, address: input.address }, select: { id: true } })) throw new PingWatchError("That address is already in ping watch.", 409);
  await checkCustomer(organizationId, input.customerId);
  const addressChanged = input.address !== undefined && input.address !== t.address;
  const current = await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id }, select: { enabled: true } });
  const pauseChange = input.enabled !== undefined && input.enabled !== current.enabled ? (input.enabled ? "RESUMED" : "PAUSED") : null;
  await prisma.nmsPingTarget.update({ where: { id }, data: {
    ...input,
    // A new address (or resuming) starts afresh: checked straight away.
    ...(addressChanged || pauseChange === "RESUMED" ? { state: "UNKNOWN", stateSince: new Date(), failureCount: 0, firstFailAt: null, lastRttMs: null, lastLossPct: null, nextCheckAt: new Date() } : {}),
  } });
  if (pauseChange) await prisma.nmsPingTargetEvent.create({ data: { organizationId, targetId: id, kind: pauseChange } });
  await audit(organizationId, actorId, "NMS_PING_TARGET_UPDATED", id, `Ping watch: ${input.name ?? t.name} (${input.address ?? t.address}) changed`);
}

export async function deleteTarget(organizationId: string, actorId: string, id: string) {
  const t = await prisma.nmsPingTarget.findFirst({ where: { id, organizationId }, select: { id: true, name: true, address: true } });
  if (!t) throw new PingWatchError("Address not found.", 404);
  await prisma.nmsPingTarget.delete({ where: { id } });
  await audit(organizationId, actorId, "NMS_PING_TARGET_REMOVED", id, `Ping watch: ${t.name} (${t.address}) removed`);
}

/** Next state from a check: DOWN only after DOWN_AFTER failed checks in a row; UP on the first reply. */
export function nextPingState(previous: string, failureCount: number, ok: boolean) {
  if (ok) return { state: "UP", failureCount: 0 };
  const failures = failureCount + 1;
  return { state: failures >= DOWN_AFTER ? "DOWN" : previous === "UNKNOWN" ? "UNKNOWN" : previous, failureCount: failures };
}

export type PingWatchDeps = { ping: (address: string) => Promise<PingResult>; now: () => Date };
const defaultDeps: PingWatchDeps = { ping: (address) => ping(address, 1000, 3), now: () => new Date() };

/** Check every address that is due (organizations with monitoring, not suspended), a few at a time. */
export async function runPingWatchCycle(deps: PingWatchDeps = defaultDeps, concurrency = 16) {
  const now = deps.now();
  const due = await prisma.nmsPingTarget.findMany({
    where: { enabled: true, nextCheckAt: { lte: now }, organization: moduleWhere("monitoring") },
    select: { id: true, organizationId: true, address: true, state: true, failureCount: true, firstFailAt: true }, take: 500, orderBy: { nextCheckAt: "asc" },
  });
  const changed = new Set<string>();
  const results: Array<{ id: string; state: string; changed: boolean }> = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, async () => {
    while (next < due.length) {
      const t = due[next++];
      const r = await deps.ping(t.address).catch(() => ({ ok: false, rttMs: null, lossPct: 100 }) as PingResult);
      const at = deps.now();
      const s = nextPingState(t.state, t.failureCount, r.ok);
      const isChange = s.state !== t.state && s.state !== "UNKNOWN";
      // When it really stopped answering: the first failed check of this run, not the check that confirmed it.
      const firstFailAt = r.ok ? null : t.firstFailAt ?? at;
      const changedAt = s.state === "DOWN" ? firstFailAt ?? at : at;
      const loss = r.lossPct ?? (r.ok ? 0 : 100);
      const hour = new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000);
      const rtt = r.ok && r.rttMs !== null ? r.rttMs : null;
      await prisma.$transaction([
        prisma.nmsPingTarget.update({ where: { id: t.id }, data: {
          state: s.state, failureCount: s.failureCount, firstFailAt, lastCheckedAt: at, nextCheckAt: new Date(at.getTime() + PING_WATCH_INTERVAL_SEC * 1000),
          lastRttMs: rtt, lastLossPct: loss, ...(isChange ? { stateSince: changedAt } : {}),
        } }),
        ...(isChange ? [prisma.nmsPingTargetEvent.create({ data: { organizationId: t.organizationId, targetId: t.id, kind: s.state, at: changedAt } })] : []),
        // Hourly statistics for the report (one row per address and hour).
        prisma.$executeRaw`
          INSERT INTO "NmsPingTargetHour" ("targetId", "organizationId", hour, checks, failures, "rttSum", "rttCount", "rttMax", "lossSum")
          VALUES (${t.id}::uuid, ${t.organizationId}::uuid, ${hour}, 1, ${r.ok ? 0 : 1}, ${rtt ?? 0}, ${rtt === null ? 0 : 1}, ${rtt}, ${loss})
          ON CONFLICT ("targetId", hour) DO UPDATE SET checks = "NmsPingTargetHour".checks + 1, failures = "NmsPingTargetHour".failures + EXCLUDED.failures,
            "rttSum" = "NmsPingTargetHour"."rttSum" + EXCLUDED."rttSum", "rttCount" = "NmsPingTargetHour"."rttCount" + EXCLUDED."rttCount",
            "rttMax" = GREATEST("NmsPingTargetHour"."rttMax", EXCLUDED."rttMax"), "lossSum" = "NmsPingTargetHour"."lossSum" + EXCLUDED."lossSum"`,
      ]);
      if (isChange) changed.add(t.organizationId);
      results.push({ id: t.id, state: s.state, changed: isChange });
    }
  }));
  // Walls and screens refresh at once on a change.
  if (changed.size) await publish(changed, "state").catch(() => {});
  return results;
}

/** Old up / down history (keep 90 days). */
export async function prunePingEvents(days = 90) {
  const before = new Date(Date.now() - days * 86_400_000);
  const [{ count }] = await Promise.all([
    prisma.nmsPingTargetEvent.deleteMany({ where: { at: { lt: before } } }),
    prisma.nmsPingTargetHour.deleteMany({ where: { hour: { lt: before } } }),
  ]);
  return count;
}
