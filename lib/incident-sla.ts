import type { IncidentSeverity, IncidentSlaTier } from "@prisma/client";

export const incidentSlaTiers: Record<IncidentSlaTier, { label: string; defaultMinutes: number }> = {
  TOTAL_DOWNTIME: { label: "Total downtime", defaultMinutes: 24 * 60 },
  MINOR: { label: "Minor", defaultMinutes: 9 * 60 },
  BASIC_SUPPORT: { label: "Basic support", defaultMinutes: 6 * 60 },
};

export type IncidentSlaTargetRule = {
  severity: IncidentSeverity;
  tier: IncidentSlaTier;
  targetMinutes: number;
};

export type IncidentSlaSchedule = {
  timeZone: string;
  workingDays: number[];
  startTime: string;
  endTime: string;
};

export type IncidentSlaPolicy = IncidentSlaSchedule & {
  enabled: boolean;
  targets: IncidentSlaTargetRule[];
};

export type IncidentSlaState = {
  tier: IncidentSlaTier;
  targetMinutes: number;
  elapsedMinutes: number;
  remainingMinutes: number;
  overdue: boolean;
};

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number };
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function zonedParts(date: Date, timeZone: string): ZonedParts {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour"), minute: value("minute") };
}

function localDateTimeToUtc(parts: ZonedParts, timeZone: string) {
  const wanted = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  let candidate = wanted;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = zonedParts(new Date(candidate), timeZone);
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    const adjustment = wanted - represented;
    if (adjustment === 0) break;
    candidate += adjustment;
  }
  return new Date(candidate);
}

function parseTime(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return { hour, minute };
}

export function isValidTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format();
    return true;
  } catch {
    return false;
  }
}

export function isValidWorkSchedule(schedule: IncidentSlaSchedule) {
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return isValidTimeZone(schedule.timeZone)
    && schedule.workingDays.length > 0
    && schedule.workingDays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    && new Set(schedule.workingDays).size === schedule.workingDays.length
    && timePattern.test(schedule.startTime)
    && timePattern.test(schedule.endTime)
    && schedule.startTime < schedule.endTime;
}

export function calculateBusinessMinutes(start: Date, end: Date, schedule: IncidentSlaSchedule) {
  if (!isValidWorkSchedule(schedule) || end <= start) return 0;

  const localStart = zonedParts(start, schedule.timeZone);
  const localEnd = zonedParts(end, schedule.timeZone);
  const day = new Date(Date.UTC(localStart.year, localStart.month - 1, localStart.day));
  const lastDay = Date.UTC(localEnd.year, localEnd.month - 1, localEnd.day);
  const [startHour, endHour] = [parseTime(schedule.startTime), parseTime(schedule.endTime)];
  let totalMilliseconds = 0;

  while (day.getTime() <= lastDay) {
    if (schedule.workingDays.includes(day.getUTCDay())) {
      const year = day.getUTCFullYear();
      const month = day.getUTCMonth() + 1;
      const date = day.getUTCDate();
      const windowStart = localDateTimeToUtc({ year, month, day: date, ...startHour }, schedule.timeZone).getTime();
      const windowEnd = localDateTimeToUtc({ year, month, day: date, ...endHour }, schedule.timeZone).getTime();
      totalMilliseconds += Math.max(0, Math.min(end.getTime(), windowEnd) - Math.max(start.getTime(), windowStart));
    }
    day.setUTCDate(day.getUTCDate() + 1);
  }

  return Math.floor(totalMilliseconds / 60_000);
}

export function getIncidentSlaState(
  incident: { severity: IncidentSeverity; createdAt: Date; closedAt: Date | null; status?: string },
  policy: IncidentSlaPolicy | null,
  now = new Date(),
): IncidentSlaState | null {
  if (!policy?.enabled || incident.closedAt || incident.status === "CLOSED") return null;
  const target = policy.targets.find(({ severity }) => severity === incident.severity);
  if (!target) return null;
  const elapsedMinutes = calculateBusinessMinutes(incident.createdAt, now, policy);
  const remainingMinutes = target.targetMinutes - elapsedMinutes;
  return {
    tier: target.tier,
    targetMinutes: target.targetMinutes,
    elapsedMinutes,
    remainingMinutes,
    overdue: remainingMinutes < 0,
  };
}
