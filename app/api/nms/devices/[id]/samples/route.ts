import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { rollupSource } from "@/lib/nms/rollups";
import { OLT_DEVICE_METRICS, OLT_PORT_METRICS } from "@/lib/nms/olt-dashboard";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

// OLT ONT counts (T4, lib/nms/olt-dashboard.ts) are device metrics; PON port counts are port metrics.
const DEVICE_METRICS = ["rttMs", "lossPct", "jitterMs", "cpuPct", "memoryPct", "diskPct", "temperatureC", ...OLT_DEVICE_METRICS] as const;
const PORT_METRICS = ["inBps", "outBps", "inErrorsPerMin", "outErrorsPerMin", "rxDbm", "txDbm", "sfpTemperatureC", ...OLT_PORT_METRICS] as const;
const querySchema = z.object({
  metric: z.enum([...DEVICE_METRICS, ...PORT_METRICS]),
  interfaceId: z.string().regex(UUID).optional(),
  hours: z.coerce.number().int().min(1).max(24 * 366).default(24),
  /** Short ranges (5 and 15 minutes, docs/p12-noc.md N1); wins over hours. */
  minutes: z.coerce.number().int().min(5).max(1440).optional(),
});

/** At most this many points per series; samples are averaged into time buckets. */
const MAX_POINTS = 240;

type Point = { t: Date; avg: number; min: number; max: number };
type Stats = { avg: number | null; min: number | null; max: number | null; p95: number | null; last: number | null };

/**
 * GET /api/nms/devices/:id/samples?metric=inBps&interfaceId=…&hours=24
 * Graph series: [{ t, avg, min, max }] in time buckets, plus stats { last, avg, min, max, p95 }
 * (p95 = 95th percentile, the usual basis for traffic reporting and burstable billing).
 * Up to 48 hours comes from raw samples; longer ranges from the hourly (up to 90 days)
 * or daily summaries (lib/nms/rollups.ts), where p95 is taken over the hourly / daily
 * averages and so is approximate. `source` says which was used.
 * rttMs, cpuPct, memoryPct, diskPct and temperatureC are per device; traffic, error and SFP
 * (rxDbm, txDbm, sfpTemperatureC) metrics need an interfaceId.
 */
export async function GET(request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: `Choose a metric (${[...DEVICE_METRICS, ...PORT_METRICS].join(", ")}) and 1 hour to 366 days.` }, { status: 400 });
  const { metric, interfaceId, minutes } = parsed.data;
  const rangeSeconds = minutes ? minutes * 60 : parsed.data.hours * 3600;
  const hours = rangeSeconds / 3600;
  const deviceMetric = (DEVICE_METRICS as readonly string[]).includes(metric);
  if (!deviceMetric && !interfaceId) return NextResponse.json({ error: "Port graphs need an interfaceId." }, { status: 400 });

  const device = await prisma.nmsDevice.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true } });
  if (!device) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  if (interfaceId) {
    const owned = await prisma.nmsInterface.findFirst({ where: { id: interfaceId, deviceId: id }, select: { id: true } });
    if (!owned) return NextResponse.json({ error: "Interface not found on this device." }, { status: 404 });
  }

  const source = rollupSource(hours);
  // Raw samples: 10-second buckets for an hour or less (each poll its own point), else minutes.
  const grainSeconds = source === "HOUR" ? 3600 : source === "DAY" ? 86_400 : rangeSeconds <= 3600 ? 10 : 60;
  const bucketSeconds = Math.max(grainSeconds, Math.ceil(rangeSeconds / MAX_POINTS / grainSeconds) * grainSeconds);
  const since = new Date(Date.now() - rangeSeconds * 1000);
  const scope = interfaceId ? Prisma.sql`"interfaceId" = ${interfaceId}::uuid` : Prisma.sql`"interfaceId" IS NULL`;

  let points: Point[];
  let stats: Stats | undefined;
  if (source === "RAW") {
    points = await prisma.$queryRaw<Point[]>`
      SELECT date_bin(make_interval(secs => ${bucketSeconds}), "at", TIMESTAMP '2000-01-01') AS t,
             avg("value")::float8 AS avg, min("value")::float8 AS min, max("value")::float8 AS max
      FROM "NmsSample"
      WHERE "deviceId" = ${id}::uuid AND ${scope} AND "metric" = ${metric} AND "at" >= ${since}
      GROUP BY 1 ORDER BY 1`;
    [stats] = await prisma.$queryRaw<Stats[]>`
      SELECT avg("value")::float8 AS avg, min("value")::float8 AS min, max("value")::float8 AS max,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "value")::float8 AS p95,
             (array_agg("value" ORDER BY "at" DESC))[1]::float8 AS last
      FROM "NmsSample"
      WHERE "deviceId" = ${id}::uuid AND ${scope} AND "metric" = ${metric} AND "at" >= ${since}`;
  } else {
    points = await prisma.$queryRaw<Point[]>`
      SELECT date_bin(make_interval(secs => ${bucketSeconds}), "at", TIMESTAMP '2000-01-01') AS t,
             (sum("avg" * "count") / sum("count"))::float8 AS avg, min("min")::float8 AS min, max("max")::float8 AS max
      FROM "NmsSampleRollup"
      WHERE "deviceId" = ${id}::uuid AND ${scope} AND "metric" = ${metric} AND "grain" = ${source} AND "at" >= ${since}
      GROUP BY 1 ORDER BY 1`;
    [stats] = await prisma.$queryRaw<Stats[]>`
      SELECT (sum("avg" * "count") / NULLIF(sum("count"), 0))::float8 AS avg, min("min")::float8 AS min, max("max")::float8 AS max,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY "avg")::float8 AS p95,
             (array_agg("avg" ORDER BY "at" DESC))[1]::float8 AS last
      FROM "NmsSampleRollup"
      WHERE "deviceId" = ${id}::uuid AND ${scope} AND "metric" = ${metric} AND "grain" = ${source} AND "at" >= ${since}`;
  }
  return NextResponse.json({
    metric, interfaceId: interfaceId ?? null, hours, minutes: minutes ?? null, bucketSeconds, source,
    stats: stats?.avg === null || stats?.avg === undefined ? null : stats,
    points: points.map((p) => ({ t: p.t, avg: p.avg, min: p.min, max: p.max })),
  });
}
