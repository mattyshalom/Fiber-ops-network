import type { FieldJobKind } from "@prisma/client";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * Technician time sheets (2026-12-01), from the times every job already records:
 *   travel   "On my way" (startedAt) → "On site" (arrivedAt)
 *   on site  "On site" (arrivedAt)   → finished (doneAt)
 * A job counts on the day it was finished, in the organization's time zone (P5_TIME_ZONE, Lagos).
 * Odd times are shown, not hidden: a job finished without pressing On my way / On site has no
 * travel or on-site time and is flagged; a stretch over 12 hours is counted and flagged to check.
 * Times sent later from a phone that was offline carry the moment the button was pressed.
 */

export const LONG_MINUTES = 12 * 60;
const minutes = (a: Date | null, b: Date | null) => (a && b && b >= a ? Math.round((b.getTime() - a.getTime()) / 60_000) : null);

export type JobTimesInput = { startedAt: Date | null; arrivedAt: Date | null; doneAt: Date | null };

/** Travel and on-site minutes of one finished job, with what looks wrong. */
export function jobTimes(j: JobTimesInput) {
  const flags: string[] = [];
  let travel = minutes(j.startedAt, j.arrivedAt);
  let onSite = minutes(j.arrivedAt, j.doneAt);
  // Finishing sets missing times to the moment of finishing, so 0 means the button was not pressed.
  if (!j.startedAt || travel === 0) { travel = null; flags.push("On my way was not pressed"); }
  if (!j.arrivedAt || onSite === 0) { onSite = null; flags.push("On site was not pressed"); }
  if (travel !== null && travel > LONG_MINUTES) flags.push(`Travel ${hm(travel)}: check`);
  if (onSite !== null && onSite > LONG_MINUTES) flags.push(`On site ${hm(onSite)}: check`);
  return { travel, onSite, total: (travel ?? 0) + (onSite ?? 0), flags };
}

/** 95 → "1:35". */
export const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;

/** YYYY-MM-DD and HH:MM in the time zone. */
export function localDate(d: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export function localTime(d: Date | null, timeZone: string) {
  return d ? new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(d) : null;
}

/** The instant a local day (YYYY-MM-DD) starts in the time zone. */
export function startOfLocalDay(day: string, timeZone: string) {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  // The zone's offset at that moment: how far its wall clock is from UTC.
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return new Date(guess - (wall - guess));
}

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_DAYS = 93;

type Row = { id: bigint; kind: FieldJobKind; title: string; startedAt: Date | null; arrivedAt: Date | null; doneAt: Date | null; assignedTo: { id: string; displayName: string } | null; customer: { accountRef: string; name: string } | null };

/** One technician's days and jobs (pure, for tests and the API). */
export function buildTimesheet(rows: Row[], timeZone: string) {
  const people = new Map<string, { user: { id: string; displayName: string }; jobs: ReturnType<typeof jobRow>[] }>();
  for (const r of rows) {
    if (!r.assignedTo || !r.doneAt) continue;
    const p = people.get(r.assignedTo.id) ?? { user: r.assignedTo, jobs: [] };
    p.jobs.push(jobRow(r, timeZone));
    people.set(r.assignedTo.id, p);
  }
  return [...people.values()].sort((a, b) => a.user.displayName.localeCompare(b.user.displayName)).map(({ user, jobs }) => {
    const byDay = new Map<string, typeof jobs>();
    for (const j of jobs) byDay.set(j.date, [...(byDay.get(j.date) ?? []), j]);
    const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, list]) => {
      const starts = list.map((j) => j.startedAt ?? j.arrivedAt ?? j.doneAt).filter((x): x is Date => !!x);
      const ends = list.map((j) => j.doneAt).filter((x): x is Date => !!x);
      return {
        date, jobs: list.length, travel: sum(list.map((j) => j.travel)), onSite: sum(list.map((j) => j.onSite)), total: sum(list.map((j) => j.total)),
        firstStart: localTime(new Date(Math.min(...starts.map((d) => d.getTime()))), timeZone), lastDone: localTime(new Date(Math.max(...ends.map((d) => d.getTime()))), timeZone),
        flagged: list.filter((j) => j.flags.length).length,
      };
    });
    return { user, days, jobs: jobs.sort((a, b) => a.doneAt!.getTime() - b.doneAt!.getTime()),
      totals: { days: days.length, jobs: jobs.length, travel: sum(jobs.map((j) => j.travel)), onSite: sum(jobs.map((j) => j.onSite)), total: sum(jobs.map((j) => j.total)), flagged: jobs.filter((j) => j.flags.length).length } };
  });
}

const sum = (xs: Array<number | null>) => xs.reduce<number>((n, x) => n + (x ?? 0), 0);

function jobRow(r: Row, timeZone: string) {
  const t = jobTimes(r);
  return { id: r.id.toString(), kind: r.kind, title: r.title, customer: r.customer ? `${r.customer.accountRef} ${r.customer.name}` : null, date: localDate(r.doneAt!, timeZone),
    startedAt: r.startedAt, arrivedAt: r.arrivedAt, doneAt: r.doneAt, onTheWay: localTime(r.startedAt, timeZone), onSiteAt: localTime(r.arrivedAt, timeZone), doneAtText: localTime(r.doneAt, timeZone), ...t };
}

/** The organization's finished jobs between two local days (inclusive), for one person or everyone. */
export async function timesheet(organizationId: string, from: string, to: string, userId?: string | null, timeZone = rollupTimeZone()) {
  const start = startOfLocalDay(from, timeZone);
  const next = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)) + 1));
  const end = startOfLocalDay(next.toISOString().slice(0, 10), timeZone);
  const rows = await prisma.fieldJob.findMany({
    where: { organizationId, status: "DONE", doneAt: { gte: start, lt: end }, assignedToId: userId ? userId : { not: null } },
    select: { id: true, kind: true, title: true, startedAt: true, arrivedAt: true, doneAt: true, assignedTo: { select: { id: true, displayName: true } }, customer: { select: { accountRef: true, name: true } } },
    orderBy: { doneAt: "asc" }, take: 20_000,
  });
  return { from, to, timeZone, people: buildTimesheet(rows, timeZone) };
}
