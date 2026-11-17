import { prisma } from "@/lib/prisma";

/**
 * Long-term graph history (docs/p7-nms.md §18). Raw samples are kept 48 hours;
 * before they go, they are summarised per hour (avg / min / max / count), and
 * hours per day (days in the organization's time zone, P5_TIME_ZONE). The
 * current hour and day are included and recomputed on the next run, so long
 * graphs reach the present. Runs from the poller every few minutes; each run
 * only recomputes from its last position (kept in NmsWorkerState), so it stays
 * cheap however much history there is.
 */

const HOUR_KEY = "rollup.hour";
const DAY_KEY = "rollup.day";
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const rollupTimeZone = () => process.env.P5_TIME_ZONE?.trim() || "Africa/Lagos";

async function position(key: string) {
  const row = await prisma.nmsWorkerState.findUnique({ where: { key } });
  const at = row ? new Date(row.value) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}
const save = (key: string, at: Date) => prisma.nmsWorkerState.upsert({ where: { key }, create: { key, value: at.toISOString() }, update: { value: at.toISOString() } });

/** Hours from `from` up to now (the current hour included) from raw samples. */
export async function rollupHours(from: Date, now: Date) {
  return prisma.$executeRaw`
    INSERT INTO "NmsSampleRollup" ("organizationId", "deviceId", "interfaceId", "interfaceKey", "metric", "grain", "at", "avg", "min", "max", "count")
    SELECT "organizationId", "deviceId", "interfaceId", COALESCE("interfaceId"::text, ''), "metric", 'HOUR', date_trunc('hour', "at"),
           avg("value"), min("value"), max("value"), count(*)::int
    FROM "NmsSample"
    WHERE "at" >= ${from} AND "at" <= ${now}
    GROUP BY 1, 2, 3, 4, 5, 7
    ON CONFLICT ("deviceId", "interfaceKey", "metric", "grain", "at")
    DO UPDATE SET "avg" = EXCLUDED."avg", "min" = EXCLUDED."min", "max" = EXCLUDED."max", "count" = EXCLUDED."count"`;
}

/** Days (local midnight to midnight) from hourly rows; the average is weighted by sample count. */
export async function rollupDays(from: Date, now: Date, timeZone = rollupTimeZone()) {
  return prisma.$executeRaw`
    INSERT INTO "NmsSampleRollup" ("organizationId", "deviceId", "interfaceId", "interfaceKey", "metric", "grain", "at", "avg", "min", "max", "count")
    SELECT "organizationId", "deviceId", "interfaceId", "interfaceKey", "metric", 'DAY',
           (date_trunc('day', ("at" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}) AT TIME ZONE ${timeZone}) AT TIME ZONE 'UTC',
           sum("avg" * "count") / sum("count"), min("min"), max("max"), sum("count")::int
    FROM "NmsSampleRollup"
    WHERE "grain" = 'HOUR' AND "at" >= ${from} AND "at" <= ${now}
    -- By position: the time zone is sent as a parameter, so the expression cannot be repeated here.
    GROUP BY 1, 2, 3, 4, 5, 7
    ON CONFLICT ("deviceId", "interfaceKey", "metric", "grain", "at")
    DO UPDATE SET "avg" = EXCLUDED."avg", "min" = EXCLUDED."min", "max" = EXCLUDED."max", "count" = EXCLUDED."count"`;
}

/**
 * One pass: hours since the last position (first run: the last 48 hours), then
 * days since the last position (first run: the last 90 days of hours). Positions
 * move to the start of the previous hour / local day, which are recomputed next time.
 */
export async function runRollups(now = new Date(), timeZone = rollupTimeZone()) {
  const hourStart = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
  const hourFrom = (await position(HOUR_KEY)) ?? new Date(hourStart.getTime() - 48 * HOUR_MS);
  const hours = await rollupHours(hourFrom, now);
  // Next time, redo the previous hour too: a poll that started at 10:59:59 may be written just after 11:00.
  await save(HOUR_KEY, new Date(hourStart.getTime() - HOUR_MS));

  // Local midnights, worked out in local time so days are always rebuilt whole (also across
  // daylight-saving changes): yesterday (where the next run starts) and 90 days ago (first run).
  const [{ yesterday, firstRun }] = await prisma.$queryRaw<Array<{ yesterday: Date; firstRun: Date }>>`
    WITH local AS (SELECT date_trunc('day', (${now}::timestamp AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}) AS today)
    SELECT ((today - interval '1 day') AT TIME ZONE ${timeZone}) AT TIME ZONE 'UTC' AS yesterday,
           ((today - interval '90 days') AT TIME ZONE ${timeZone}) AT TIME ZONE 'UTC' AS "firstRun"
    FROM local`;
  const dayFrom = (await position(DAY_KEY)) ?? firstRun;
  const days = await rollupDays(dayFrom, now, timeZone);
  await save(DAY_KEY, yesterday);
  return { hours, days };
}

/** Deletes summaries past their retention. */
export async function pruneRollups(now = new Date(), hourlyDays = Number(process.env.NMS_HOURLY_RETENTION_DAYS) || 90, dailyDays = Number(process.env.NMS_DAILY_RETENTION_DAYS) || 730) {
  const [hourly, daily] = await Promise.all([
    prisma.nmsSampleRollup.deleteMany({ where: { grain: "HOUR", at: { lt: new Date(now.getTime() - hourlyDays * DAY_MS) } } }),
    prisma.nmsSampleRollup.deleteMany({ where: { grain: "DAY", at: { lt: new Date(now.getTime() - dailyDays * DAY_MS) } } }),
  ]);
  return hourly.count + daily.count;
}

/** Which table serves a graph of this many hours: raw up to 48 h, hourly up to 90 days, then daily. */
export function rollupSource(hours: number): "RAW" | "HOUR" | "DAY" {
  if (hours <= 48) return "RAW";
  if (hours <= 90 * 24) return "HOUR";
  return "DAY";
}
