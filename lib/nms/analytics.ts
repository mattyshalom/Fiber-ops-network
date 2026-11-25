import { Prisma } from "@prisma/client";
import { localDay } from "@/lib/billing/cycle";
import { outageIntervals, overall, summarize, windowsFor, type Interval } from "@/lib/nms/availability";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { loadNmsSettings, thresholdsFor } from "@/lib/nms/settings";
import { prisma } from "@/lib/prisma";

/**
 * Network analytics (docs/p12-noc.md N3): comparisons and leaders across the whole network, from the
 * samples the poller already stores. Everything is aggregated in the database: raw samples up to six
 * hours, hourly summaries up to 90 days, daily beyond — so the cost grows with time buckets, not with
 * every poll of every device.
 */
export const ANALYTICS_HOURS = [1, 6, 24, 168, 720] as const;
type Source = "RAW" | "HOUR" | "DAY";
const sourceFor = (hours: number): Source => (hours <= 6 ? "RAW" : hours <= 90 * 24 ? "HOUR" : "DAY");

type PerfRow = { deviceId: string; metric: string; avg: number | null; p95: number | null; max: number | null; n: number };
type TrafficRow = { interfaceId: string; deviceId: string; inAvg: number | null; outAvg: number | null; inPeak: number | null; outPeak: number | null };
type ErrorRow = { interfaceId: string; deviceId: string; avg: number | null; peak: number | null };

/** Per-device averages, 95th percentiles and peaks of a set of device metrics over the range. */
async function deviceMetricStats(organizationId: string, metrics: string[], since: Date, source: Source) {
  if (source === "RAW") {
    return prisma.$queryRaw<PerfRow[]>`
      SELECT "deviceId", metric, avg(value)::float8 AS avg, percentile_cont(0.95) WITHIN GROUP (ORDER BY value)::float8 AS p95, max(value)::float8 AS max, count(*)::int AS n
      FROM "NmsSample" WHERE "organizationId" = ${organizationId}::uuid AND "interfaceId" IS NULL AND metric IN (${Prisma.join(metrics)}) AND at >= ${since}
      GROUP BY 1, 2`;
  }
  return prisma.$queryRaw<PerfRow[]>`
    SELECT "deviceId", metric, (sum(avg * count) / NULLIF(sum(count), 0))::float8 AS avg, percentile_cont(0.95) WITHIN GROUP (ORDER BY avg)::float8 AS p95, max(max)::float8 AS max, sum(count)::int AS n
    FROM "NmsSampleRollup" WHERE "organizationId" = ${organizationId}::uuid AND "interfaceKey" = '' AND metric IN (${Prisma.join(metrics)}) AND grain = ${source} AND at >= ${since}
    GROUP BY 1, 2`;
}

/** Response time, loss and jitter for every pinged device, worst first. */
export async function performanceComparison(organizationId: string, hours: number, now = new Date()) {
  const since = new Date(now.getTime() - hours * 3_600_000);
  const [rows, devices] = await Promise.all([
    deviceMetricStats(organizationId, ["rttMs", "lossPct", "jitterMs"], since, sourceFor(hours)),
    prisma.nmsDevice.findMany({ where: { organizationId, pingEnabled: true }, select: { id: true, name: true, kind: true, state: true } }),
  ]);
  const by = new Map<string, Record<string, PerfRow>>();
  for (const r of rows) by.set(r.deviceId, { ...(by.get(r.deviceId) ?? {}), [r.metric]: r });
  return devices.map((d) => {
    const m = by.get(d.id) ?? {};
    return {
      id: d.id, name: d.name, kind: d.kind, state: d.state,
      rtt: m.rttMs ? { avg: m.rttMs.avg, p95: m.rttMs.p95, max: m.rttMs.max } : null,
      loss: m.lossPct ? { avg: m.lossPct.avg, max: m.lossPct.max } : null,
      jitter: m.jitterMs ? { avg: m.jitterMs.avg, p95: m.jitterMs.p95 } : null,
    };
  }).sort((a, b) => (b.rtt?.avg ?? -1) - (a.rtt?.avg ?? -1) || a.name.localeCompare(b.name));
}

/** Average and peak traffic per monitored port over the range; leaders by inbound and outbound, and per device. */
export async function trafficLeaders(organizationId: string, hours: number, now = new Date(), top = 10) {
  const since = new Date(now.getTime() - hours * 3_600_000);
  const source = sourceFor(hours);
  const rows = source === "RAW"
    ? await prisma.$queryRaw<TrafficRow[]>`
      SELECT "interfaceId", "deviceId",
             avg(value) FILTER (WHERE metric = 'inBps')::float8 AS "inAvg", avg(value) FILTER (WHERE metric = 'outBps')::float8 AS "outAvg",
             max(value) FILTER (WHERE metric = 'inBps')::float8 AS "inPeak", max(value) FILTER (WHERE metric = 'outBps')::float8 AS "outPeak"
      FROM "NmsSample" WHERE "organizationId" = ${organizationId}::uuid AND "interfaceId" IS NOT NULL AND metric IN ('inBps', 'outBps') AND at >= ${since}
      GROUP BY 1, 2`
    : await prisma.$queryRaw<TrafficRow[]>`
      SELECT "interfaceId", "deviceId",
             (sum(avg * count) FILTER (WHERE metric = 'inBps') / NULLIF(sum(count) FILTER (WHERE metric = 'inBps'), 0))::float8 AS "inAvg",
             (sum(avg * count) FILTER (WHERE metric = 'outBps') / NULLIF(sum(count) FILTER (WHERE metric = 'outBps'), 0))::float8 AS "outAvg",
             max(max) FILTER (WHERE metric = 'inBps')::float8 AS "inPeak", max(max) FILTER (WHERE metric = 'outBps')::float8 AS "outPeak"
      FROM "NmsSampleRollup" WHERE "organizationId" = ${organizationId}::uuid AND "interfaceId" IS NOT NULL AND metric IN ('inBps', 'outBps') AND grain = ${source} AND at >= ${since}
      GROUP BY 1, 2`;
  const ports = await prisma.nmsInterface.findMany({ where: { id: { in: rows.map((r) => r.interfaceId) } }, select: { id: true, name: true, alias: true, speedMbps: true, device: { select: { id: true, name: true } } } });
  const portById = new Map(ports.map((p) => [p.id, p]));
  const list = rows.flatMap((r) => {
    const p = portById.get(r.interfaceId);
    return p ? [{ id: p.id, deviceId: p.device.id, device: p.device.name, name: p.alias ? `${p.name} · ${p.alias}` : p.name, speedMbps: p.speedMbps, inAvg: r.inAvg, outAvg: r.outAvg, inPeak: r.inPeak, outPeak: r.outPeak }] : [];
  });
  const devices = new Map<string, { id: string; name: string; inAvg: number; outAvg: number; ports: number }>();
  for (const p of list) {
    const d = devices.get(p.deviceId) ?? { id: p.deviceId, name: p.device, inAvg: 0, outAvg: 0, ports: 0 };
    d.inAvg += p.inAvg ?? 0; d.outAvg += p.outAvg ?? 0; d.ports += 1;
    devices.set(p.deviceId, d);
  }
  return {
    topIn: [...list].filter((p) => p.inAvg !== null).sort((a, b) => b.inAvg! - a.inAvg!).slice(0, top),
    topOut: [...list].filter((p) => p.outAvg !== null).sort((a, b) => b.outAvg! - a.outAvg!).slice(0, top),
    topDevices: [...devices.values()].sort((a, b) => b.inAvg + b.outAvg - (a.inAvg + a.outAvg)).slice(0, top),
    monitoredPorts: list.length,
  };
}

/** Ports that counted errors over the range, worst first (average and peak errors per minute, in + out). */
export async function portErrors(organizationId: string, hours: number, now = new Date(), top = 15) {
  const since = new Date(now.getTime() - hours * 3_600_000);
  const source = sourceFor(hours);
  const rows = source === "RAW"
    ? await prisma.$queryRaw<ErrorRow[]>`
      SELECT "interfaceId", "deviceId", sum(value)::float8 / NULLIF(count(DISTINCT at), 0) AS avg, max(value)::float8 AS peak
      FROM "NmsSample" WHERE "organizationId" = ${organizationId}::uuid AND "interfaceId" IS NOT NULL AND metric IN ('inErrorsPerMin', 'outErrorsPerMin') AND at >= ${since}
      GROUP BY 1, 2 HAVING max(value) > 0`
    : await prisma.$queryRaw<ErrorRow[]>`
      SELECT "interfaceId", "deviceId", (sum(avg * count) / NULLIF(sum(count), 0) * 2)::float8 AS avg, max(max)::float8 AS peak
      FROM "NmsSampleRollup" WHERE "organizationId" = ${organizationId}::uuid AND "interfaceId" IS NOT NULL AND metric IN ('inErrorsPerMin', 'outErrorsPerMin') AND grain = ${source} AND at >= ${since}
      GROUP BY 1, 2 HAVING max(max) > 0`;
  const ports = await prisma.nmsInterface.findMany({ where: { id: { in: rows.map((r) => r.interfaceId) } }, select: { id: true, name: true, alias: true, inErrorsPerMin: true, outErrorsPerMin: true, device: { select: { id: true, name: true } } } });
  const portById = new Map(ports.map((p) => [p.id, p]));
  return rows.flatMap((r) => {
    const p = portById.get(r.interfaceId);
    return p ? [{ id: p.id, deviceId: p.device.id, device: p.device.name, name: p.alias ? `${p.name} · ${p.alias}` : p.name, avgPerMin: r.avg, peakPerMin: r.peak,
      nowPerMin: p.inErrorsPerMin === null && p.outErrorsPerMin === null ? null : (p.inErrorsPerMin ?? 0) + (p.outErrorsPerMin ?? 0) }] : [];
  }).sort((a, b) => (b.avgPerMin ?? 0) - (a.avgPerMin ?? 0)).slice(0, top);
}

/** Physical ports whose state changed in the range (newest first), from the devices' last-change times. */
export async function recentPortChanges(organizationId: string, hours: number, now = new Date(), limit = 30) {
  const rows = await prisma.nmsInterface.findMany({
    where: { organizationId, lastChangeAt: { gte: new Date(now.getTime() - hours * 3_600_000) }, media: { not: "VIRTUAL" }, operStatus: { not: "notPresent" } },
    orderBy: { lastChangeAt: "desc" }, take: limit,
    select: { id: true, name: true, alias: true, operStatus: true, adminStatus: true, lastChangeAt: true, device: { select: { id: true, name: true } } },
  });
  return rows.map((r) => ({ id: r.id, deviceId: r.device.id, device: r.device.name, name: r.alias ? `${r.name} · ${r.alias}` : r.name, operStatus: r.operStatus, adminStatus: r.adminStatus, at: r.lastChangeAt }));
}

/** The alarm timeline across the network, newest first. */
export async function recentEvents(organizationId: string, limit = 40) {
  const rows = await prisma.nmsAlarmEvent.findMany({
    where: { organizationId, kind: { in: ["OPENED", "REOPENED", "ACKNOWLEDGED", "CLEARED", "NOTE"] } }, orderBy: { id: "desc" }, take: limit,
    select: { id: true, kind: true, at: true, note: true, actor: { select: { displayName: true } },
      alarm: { select: { id: true, type: true, severity: true, title: true, deviceId: true, interfaceId: true } } },
  });
  return rows.map((e) => ({ id: e.id.toString(), kind: e.kind, at: e.at, note: e.note, by: e.actor?.displayName ?? null, alarm: e.alarm }));
}

/** Network availability per local day (devices weighted by monitored time, planned maintenance excluded). */
export async function availabilityTrend(organizationId: string, days = 30, now = new Date(), tz = rollupTimeZone()) {
  const dayList = Array.from({ length: days }, (_, i) => localDay(now, tz, i - days + 1));
  const from = dayList[0].start;
  const to = now;
  const [devices, alarms, windows, settings] = await Promise.all([
    prisma.nmsDevice.findMany({ where: { organizationId, createdAt: { lt: to } }, select: { id: true, name: true, parentId: true, siteAssetId: true, createdAt: true } }),
    prisma.nmsAlarm.findMany({
      where: { organizationId, type: "DEVICE_DOWN", openedAt: { lt: to }, OR: [{ state: { not: "CLEARED" } }, { clearedAt: { gte: from } }] },
      select: { deviceId: true, events: { where: { kind: { in: ["OPENED", "REOPENED", "CLEARED"] } }, select: { kind: true, at: true } } },
    }),
    prisma.nmsMaintenanceWindow.findMany({ where: { organizationId, cancelledAt: null, startsAt: { lt: to }, endsAt: { gt: from } } }),
    loadNmsSettings(organizationId),
  ]);
  const parentOf = new Map(devices.map((d) => [d.id, d.parentId]));
  const outages = new Map<string, Interval[]>();
  for (const a of alarms) outages.set(a.deviceId, [...(outages.get(a.deviceId) ?? []), ...outageIntervals(a.events, from.getTime(), to.getTime())]);
  const maintenance = new Map(devices.map((d) => [d.id, windowsFor(d, parentOf, windows)]));
  const result = dayList.map((day, i) => {
    const start = day.start.getTime();
    const end = Math.min(i + 1 < dayList.length ? dayList[i + 1].start.getTime() : localDay(now, tz, 1).start.getTime(), to.getTime());
    const rows = devices.flatMap((d) => {
      const s = Math.max(start, d.createdAt.getTime());
      return s < end ? [{ d, summary: summarize({ from: s, to: end, outages: outages.get(d.id) ?? [], maintenance: maintenance.get(d.id) ?? [] }) }] : [];
    });
    const net = overall(rows.map((r) => r.summary));
    const worst = rows.filter((r) => r.summary.unplannedMs > 0).sort((a, b) => b.summary.unplannedMs - a.summary.unplannedMs)[0];
    return { day: day.date, availabilityPct: rows.length ? net.availabilityPct : null, outages: net.outages, downMinutes: Math.round(net.unplannedMs / 60_000),
      worst: worst ? { id: worst.d.id, name: worst.d.name, downMinutes: Math.round(worst.summary.unplannedMs / 60_000) } : null };
  });
  return { targetPct: thresholdsFor(settings).availabilityTargetPct, days: result };
}
