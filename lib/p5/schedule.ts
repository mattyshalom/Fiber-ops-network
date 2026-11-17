/**
 * Daily schedule helpers for the P5 nightly worker. Times are in the server's
 * local time zone (set TZ, e.g. TZ=Africa/Lagos, in Docker). Pure.
 */

export type DailyTime = { hour: number; minute: number };

export const DEFAULT_NIGHTLY_TIME: DailyTime = { hour: 2, minute: 0 };

/** A job whose last completion is older than this is run on worker start-up. */
export const CATCH_UP_AFTER_MS = 26 * 60 * 60 * 1000;

/** Parse "HH:MM" (24-hour). Returns null for anything else. */
export function parseDailyTime(value: string | undefined | null): DailyTime | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec((value ?? "").trim());
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

export function formatDailyTime({ hour, minute }: DailyTime): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** The next occurrence of `time` strictly after `now`, in local time. */
export function nextRunAt(now: Date, time: DailyTime): Date {
  const next = new Date(now);
  next.setHours(time.hour, time.minute, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next;
}

/** True when a job never ran or its last run is older than CATCH_UP_AFTER_MS. */
export function needsCatchUp(lastRunAt: Date | null, now: Date): boolean {
  return !lastRunAt || now.getTime() - lastRunAt.getTime() > CATCH_UP_AFTER_MS;
}
