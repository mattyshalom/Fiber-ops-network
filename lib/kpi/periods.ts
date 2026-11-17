/** KPI months ("YYYY-MM") in the organization's time zone. Pure. */

export const PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

function offsetMinutes(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const v = (t: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute"), v("second"));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The instant local midnight starts on the 1st of the month. */
function monthStart(year: number, month: number, timeZone: string) {
  const guess = Date.UTC(year, month - 1, 1);
  let at = guess - offsetMinutes(new Date(guess), timeZone) * 60_000;
  at = guess - offsetMinutes(new Date(at), timeZone) * 60_000;
  return new Date(at);
}

export function periodRange(period: string, timeZone: string) {
  const m = PERIOD_RE.exec(period);
  if (!m) throw new Error("Period must be YYYY-MM.");
  const year = Number(m[1]);
  const month = Number(m[2]);
  return { start: monthStart(year, month, timeZone), end: month === 12 ? monthStart(year + 1, 1, timeZone) : monthStart(year, month + 1, timeZone) };
}

export function currentPeriod(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(now);
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

export function shiftPeriod(period: string, months: number) {
  const m = PERIOD_RE.exec(period);
  if (!m) throw new Error("Period must be YYYY-MM.");
  const index = Number(m[1]) * 12 + Number(m[2]) - 1 + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function periodLabel(period: string) {
  const m = PERIOD_RE.exec(period);
  if (!m) return period;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}
