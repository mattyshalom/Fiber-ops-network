import { Prisma } from "@prisma/client";
import type { BucketRow } from "@/lib/nms/bandwidth";
import { prisma } from "@/lib/prisma";

/**
 * Traffic of a set of ports in time buckets: average in / out (b/s) and the
 * highest reading in each bucket. RAW = 5-minute buckets of raw readings (kept
 * 48 h); HOUR / DAY = the summaries (lib/nms/rollups.ts). Used by the bandwidth
 * panel and the customer usage pages.
 */
export type TrafficSource = "RAW" | "HOUR" | "DAY";

export function sourceFor(hours: number, from: Date, now = new Date()): { source: TrafficSource; bucketSeconds: number } {
  const ageHours = (now.getTime() - from.getTime()) / 3_600_000;
  if (hours <= 48 && ageHours <= 48) return { source: "RAW", bucketSeconds: hours <= 1 ? 60 : 300 };
  if (ageHours <= 90 * 24) return { source: "HOUR", bucketSeconds: 3600 };
  return { source: "DAY", bucketSeconds: 86_400 };
}

export async function loadTrafficBuckets(interfaceIds: string[], from: Date, to: Date, source: TrafficSource, bucketSeconds: number): Promise<BucketRow[]> {
  if (!interfaceIds.length) return [];
  const ids = Prisma.join(interfaceIds.map((id) => Prisma.sql`${id}::uuid`));
  if (source === "RAW") {
    return prisma.$queryRaw<BucketRow[]>`
      SELECT "interfaceId", date_bin(make_interval(secs => ${bucketSeconds}), "at", TIMESTAMP '2000-01-01') AS t,
             avg("value") FILTER (WHERE "metric" = 'inBps')::float8 AS "inBps", avg("value") FILTER (WHERE "metric" = 'outBps')::float8 AS "outBps",
             max("value") FILTER (WHERE "metric" = 'inBps')::float8 AS "maxInBps", max("value") FILTER (WHERE "metric" = 'outBps')::float8 AS "maxOutBps",
             count(*) FILTER (WHERE "metric" = 'outBps')::int AS "samples"
      FROM "NmsSample"
      WHERE "interfaceId" IN (${ids}) AND "metric" IN ('inBps', 'outBps') AND "at" >= ${from} AND "at" < ${to}
      GROUP BY 1, 2`;
  }
  return prisma.$queryRaw<BucketRow[]>`
    SELECT "interfaceId", "at" AS t,
           (sum("avg" * "count") FILTER (WHERE "metric" = 'inBps') / NULLIF(sum("count") FILTER (WHERE "metric" = 'inBps'), 0))::float8 AS "inBps",
           (sum("avg" * "count") FILTER (WHERE "metric" = 'outBps') / NULLIF(sum("count") FILTER (WHERE "metric" = 'outBps'), 0))::float8 AS "outBps",
           max("max") FILTER (WHERE "metric" = 'inBps')::float8 AS "maxInBps", max("max") FILTER (WHERE "metric" = 'outBps')::float8 AS "maxOutBps",
           sum("count") FILTER (WHERE "metric" = 'outBps')::int AS "samples"
    FROM "NmsSampleRollup"
    WHERE "interfaceId" IN (${ids}) AND "metric" IN ('inBps', 'outBps') AND "grain" = ${source} AND "at" >= ${from} AND "at" < ${to}
    GROUP BY 1, 2`;
}
