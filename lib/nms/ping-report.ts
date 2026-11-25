import { summarize, type Interval } from "@/lib/nms/availability";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * Ping watch report (docs/p12-noc.md §13): an address's record — when it stopped answering and when it
 * came back, availability over 24 hours / 7 / 30 days, response time and loss per hour. Built from the
 * recorded changes (UP / DOWN at the real time, PAUSED / RESUMED) and the hourly statistics.
 */
export const REPORT_DAYS = [1, 7, 30] as const;
/** Three or more outages starting within 24 hours: the address is flapping (an unstable link, not one outage). */
export const FLAP_OUTAGES = 3;

type Ev = { kind: string; at: Date };

/**
 * Down and paused intervals from the changes, oldest first. `initial` is the state before the first
 * change (from the change just before the window). An outage still going on ends at `now`.
 */
export function intervals(events: Ev[], now: number, initial: "UP" | "DOWN" | "PAUSED" | null = null) {
  const down: Interval[] = []; const paused: Interval[] = [];
  let downFrom: number | null = initial === "DOWN" ? -Infinity : null;
  let pausedFrom: number | null = initial === "PAUSED" ? -Infinity : null;
  for (const e of [...events].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const t = e.at.getTime();
    if (e.kind === "DOWN" && downFrom === null && pausedFrom === null) downFrom = t;
    else if (e.kind === "UP" && downFrom !== null) { down.push([downFrom, t]); downFrom = null; }
    else if (e.kind === "PAUSED" && pausedFrom === null) { if (downFrom !== null) { down.push([downFrom, t]); downFrom = null; } pausedFrom = t; }
    else if (e.kind === "RESUMED" && pausedFrom !== null) { paused.push([pausedFrom, t]); pausedFrom = null; }
  }
  if (downFrom !== null) down.push([downFrom, now]);
  if (pausedFrom !== null) paused.push([pausedFrom, now]);
  return { down, paused, ongoing: downFrom !== null };
}

/** The state before `since`: the last change before it. */
async function stateBefore(targetIds: string[], since: Date) {
  if (!targetIds.length) return new Map<string, "UP" | "DOWN" | "PAUSED">();
  const rows = await prisma.$queryRaw<Array<{ targetId: string; kind: string }>>`
    SELECT DISTINCT ON ("targetId") "targetId", kind FROM "NmsPingTargetEvent"
    WHERE "targetId" = ANY(${targetIds}::uuid[]) AND at < ${since} ORDER BY "targetId", at DESC`;
  return new Map(rows.map((r) => [r.targetId, (r.kind === "RESUMED" ? "UP" : r.kind) as "UP" | "DOWN" | "PAUSED"]));
}

/** 24-hour availability, outages and flapping for every address (the wall's cards). */
export async function last24h(organizationId: string, targets: Array<{ id: string; createdAt: Date }>, now = new Date()) {
  const since = new Date(now.getTime() - 86_400_000);
  const ids = targets.map((t) => t.id);
  const [events, before] = await Promise.all([
    prisma.nmsPingTargetEvent.findMany({ where: { organizationId, targetId: { in: ids }, at: { gte: since } }, select: { targetId: true, kind: true, at: true } }),
    stateBefore(ids, since),
  ]);
  return new Map(targets.map((t) => {
    const mine = events.filter((e) => e.targetId === t.id);
    const iv = intervals(mine, now.getTime(), before.get(t.id) ?? null);
    const s = summarize({ from: Math.max(since.getTime(), t.createdAt.getTime()), to: now.getTime(), outages: iv.down, maintenance: iv.paused });
    const starts = mine.filter((e) => e.kind === "DOWN").length;
    return [t.id, { availabilityPct: s.availabilityPct, outages: starts, flapping: starts >= FLAP_OUTAGES }] as const;
  }));
}

export async function pingReport(organizationId: string, id: string, days: number, now = new Date()) {
  const target = await prisma.nmsPingTarget.findFirst({ where: { id, organizationId },
    select: { id: true, name: true, address: true, icon: true, group: true, enabled: true, state: true, stateSince: true, lastRttMs: true, lastLossPct: true, lastCheckedAt: true, createdAt: true,
      customer: { select: { id: true, accountRef: true, name: true } } } });
  if (!target) return null;
  const to = now.getTime();
  const since30 = new Date(to - 30 * 86_400_000);
  const [events, before] = await Promise.all([
    prisma.nmsPingTargetEvent.findMany({ where: { targetId: id, at: { gte: since30 } }, orderBy: { at: "asc" }, select: { kind: true, at: true } }),
    stateBefore([id], since30),
  ]);
  const iv = intervals(events, to, before.get(id) ?? null);
  const created = target.createdAt.getTime();
  const windows = [{ key: "day", hours: 24 }, { key: "week", hours: 168 }, { key: "month", hours: 720 }].map((w) => {
    const from = Math.min(to, Math.max(to - w.hours * 3_600_000, created));
    return { ...w, summary: summarize({ from, to, outages: iv.down, maintenance: iv.paused }) };
  });
  // Outages in the last 30 days, newest first (an outage that began before the window starts at the window).
  const outages = iv.down.map(([a, b], i) => ({
    from: new Date(Math.max(a, since30.getTime())), to: i === iv.down.length - 1 && iv.ongoing ? null : new Date(b),
    minutes: Math.round((b - Math.max(a, since30.getTime())) / 60_000), startedBefore: a < since30.getTime(),
  })).reverse();
  const range = new Date(to - days * 86_400_000);
  const hours = await prisma.nmsPingTargetHour.findMany({ where: { targetId: id, hour: { gte: range } }, orderBy: { hour: "asc" } });
  const flapStarts = events.filter((e) => e.kind === "DOWN" && e.at.getTime() >= to - 86_400_000).length;
  return {
    target, days, at: now.toISOString(),
    windows, outages, flapping: flapStarts >= FLAP_OUTAGES, outages24h: flapStarts,
    paused: iv.paused.filter(([, b]) => b > since30.getTime()).map(([a, b]) => ({ from: new Date(Math.max(a, since30.getTime())), to: b >= to && !target.enabled ? null : new Date(b) })),
    series: hours.map((h) => ({ hour: h.hour, checks: h.checks, failPct: h.checks ? Math.round((h.failures / h.checks) * 1000) / 10 : null,
      rttAvg: h.rttCount ? Math.round((h.rttSum / h.rttCount) * 10) / 10 : null, rttMax: h.rttMax, lossAvg: h.checks ? Math.round((h.lossSum / h.checks) * 10) / 10 : null })),
  };
}

const csvCell = (v: string | number | null) => {
  const s = String(v ?? "");
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) || safe !== s ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** The last 30 days' outages as CSV. */
export function reportCsv(r: NonNullable<Awaited<ReturnType<typeof pingReport>>>) {
  const tz = rollupTimeZone();
  const t = (d: Date | null) => (d ? d.toLocaleString("sv-SE", { timeZone: tz }) : "");
  const lines = r.outages.map((o) => [r.target.name, r.target.address, t(o.from), o.to ? t(o.to) : "still down", o.minutes].map(csvCell).join(","));
  return `﻿${["Name,Address,Stopped responding,Came back,Minutes down", ...lines].join("\r\n")}\r\n`;
}
