import { createHash, randomBytes } from "node:crypto";
import { coveredSeconds, percentile, type BucketRow } from "@/lib/nms/bandwidth";
import { loadTrafficBuckets, sourceFor, type TrafficSource } from "@/lib/nms/buckets";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { currentPeriod, periodRange, PERIOD_RE } from "@/lib/kpi/periods";
import { prisma } from "@/lib/prisma";

/**
 * Customer bandwidth use (docs/p7-nms.md §23). A port linked to a customer sits
 * on our equipment, facing them: what we send out of it is the customer's
 * DOWNLOAD (ifOut), what comes in from them is their UPLOAD (ifIn). A customer
 * with several ports has their traffic added up.
 */

export type UsagePoint = { t: string; downBps: number; upBps: number };
export type UsageStats = {
  nowDownBps: number | null; nowUpBps: number | null;
  avgDownBps: number | null; avgUpBps: number | null;
  peakDownBps: number | null; peakUpBps: number | null;
  p95DownBps: number | null; p95UpBps: number | null;
  bytesDown: number; bytesUp: number;
  /** Busier direction's 95th percentile as a share of the ports' combined speed. */
  p95UtilPct: number | null;
};

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/**
 * Sum the customer's ports bucket by bucket; download = out of our port, upload = in.
 * Data volume counts only the time each bucket's readings cover (see coveredSeconds).
 */
export function customerSeries(rows: BucketRow[], portIds: Set<string> | Map<string, number | undefined>, bucketSeconds = 300) {
  const intervals = portIds instanceof Map ? portIds : new Map([...portIds].map((id) => [id, undefined as number | undefined]));
  const sums = new Map<number, { down: number; up: number; peakDown: number; peakUp: number; bytesDown: number; bytesUp: number }>();
  for (const r of rows) {
    if (!intervals.has(r.interfaceId)) continue;
    const key = r.t.getTime();
    const s = sums.get(key) ?? { down: 0, up: 0, peakDown: 0, peakUp: 0, bytesDown: 0, bytesUp: 0 };
    const seconds = coveredSeconds(r, bucketSeconds, intervals.get(r.interfaceId));
    s.down += r.outBps ?? 0; s.up += r.inBps ?? 0;
    s.bytesDown += ((r.outBps ?? 0) * seconds) / 8; s.bytesUp += ((r.inBps ?? 0) * seconds) / 8;
    s.peakDown += r.maxOutBps ?? r.outBps ?? 0; s.peakUp += r.maxInBps ?? r.inBps ?? 0;
    sums.set(key, s);
  }
  return [...sums.entries()].sort((a, b) => a[0] - b[0]).map(([t, s]) => ({ t, ...s }));
}

export function usageStats(series: ReturnType<typeof customerSeries>, bucketSeconds: number, capacityBps: number): UsageStats {
  const down = series.map((s) => s.down);
  const up = series.map((s) => s.up);
  const last = series[series.length - 1];
  const p95Down = percentile(down, 0.95);
  const p95Up = percentile(up, 0.95);
  return {
    nowDownBps: last?.down ?? null, nowUpBps: last?.up ?? null,
    avgDownBps: mean(down), avgUpBps: mean(up),
    peakDownBps: series.length ? Math.max(...series.map((s) => s.peakDown)) : null,
    peakUpBps: series.length ? Math.max(...series.map((s) => s.peakUp)) : null,
    p95DownBps: p95Down, p95UpBps: p95Up,
    bytesDown: Math.round(series.reduce((sum, s) => sum + (s.bytesDown ?? (s.down * bucketSeconds) / 8), 0)),
    bytesUp: Math.round(series.reduce((sum, s) => sum + (s.bytesUp ?? (s.up * bucketSeconds) / 8), 0)),
    p95UtilPct: capacityBps > 0 && p95Down !== null ? Math.round((Math.max(p95Down, p95Up ?? 0) / capacityBps) * 1000) / 10 : null,
  };
}

/** At most `max` points for a chart: consecutive buckets averaged. */
export function thin(series: ReturnType<typeof customerSeries>, max = 240): UsagePoint[] {
  const step = Math.max(1, Math.ceil(series.length / max));
  const out: UsagePoint[] = [];
  for (let i = 0; i < series.length; i += step) {
    const chunk = series.slice(i, i + step);
    out.push({ t: new Date(chunk[0].t).toISOString(), downBps: mean(chunk.map((c) => c.down))!, upBps: mean(chunk.map((c) => c.up))! });
  }
  return out;
}

/** Data used per local day (for the monthly report). */
export function dailyTotals(series: ReturnType<typeof customerSeries>, bucketSeconds: number, timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const days = new Map<string, { bytesDown: number; bytesUp: number; peakDownBps: number; peakUpBps: number }>();
  for (const s of series) {
    const day = fmt.format(new Date(s.t));
    const d = days.get(day) ?? { bytesDown: 0, bytesUp: 0, peakDownBps: 0, peakUpBps: 0 };
    d.bytesDown += s.bytesDown ?? (s.down * bucketSeconds) / 8; d.bytesUp += s.bytesUp ?? (s.up * bucketSeconds) / 8;
    d.peakDownBps = Math.max(d.peakDownBps, s.peakDown); d.peakUpBps = Math.max(d.peakUpBps, s.peakUp);
    days.set(day, d);
  }
  return [...days.entries()].map(([day, d]) => ({ day, ...d, bytesDown: Math.round(d.bytesDown), bytesUp: Math.round(d.bytesUp) }));
}

export type UsageRange = { label: string; from: Date; to: Date; hours: number; period: string | null };

/** hours (24, 168, 720, 8760) or a month (YYYY-MM in the organization's time zone). */
export function resolveUsageRange(input: { hours?: number | null; period?: string | null }, now = new Date(), timeZone = rollupTimeZone()): UsageRange {
  if (input.period && PERIOD_RE.test(input.period)) {
    const { start, end } = periodRange(input.period, timeZone);
    const to = new Date(Math.min(end.getTime(), now.getTime()));
    return { label: input.period, from: start, to, hours: Math.max(1, Math.round((to.getTime() - start.getTime()) / 3_600_000)), period: input.period };
  }
  const hours = input.hours && input.hours > 0 ? input.hours : 24;
  return { label: hours >= 8760 ? "Last 12 months" : hours >= 48 ? `Last ${Math.round(hours / 24)} days` : `Last ${hours} hours`, from: new Date(now.getTime() - hours * 3_600_000), to: now, hours, period: null };
}
export const thisMonth = (now = new Date()) => currentPeriod(rollupTimeZone(), now);

type LinkedPort = { id: string; name: string; alias: string | null; speedMbps: number | null; operStatus: string; deviceName: string; customerId: string; pollIntervalSec: number };

async function linkedPorts(organizationId: string, customerIds?: string[]): Promise<LinkedPort[]> {
  const rows = await prisma.nmsInterface.findMany({
    where: { organizationId, customerId: customerIds ? { in: customerIds } : { not: null } },
    select: { id: true, name: true, alias: true, speedMbps: true, operStatus: true, customerId: true, device: { select: { name: true, pollIntervalSec: true } } },
    orderBy: [{ device: { name: "asc" } }, { ifIndex: "asc" }],
  });
  return rows.map((r) => ({ id: r.id, name: r.name, alias: r.alias, speedMbps: r.speedMbps, operStatus: r.operStatus, deviceName: r.device.name, customerId: r.customerId!, pollIntervalSec: r.device.pollIntervalSec }));
}

/** One customer's usage for a range: chart points, statistics, ports, and (for months) daily totals. */
export async function customerUsage(organizationId: string, customerId: string, range: UsageRange) {
  const customer = await prisma.customer.findFirst({ where: { id: customerId, organizationId }, select: { id: true, accountRef: true, name: true, status: true } });
  if (!customer) return null;
  const ports = await linkedPorts(organizationId, [customerId]);
  const { source, bucketSeconds } = sourceFor(range.hours, range.from, range.to);
  const rows = await loadTrafficBuckets(ports.map((p) => p.id), range.from, range.to, source, bucketSeconds);
  const series = customerSeries(rows, new Map(ports.map((p) => [p.id, p.pollIntervalSec])), bucketSeconds);
  const capacityBps = ports.reduce((sum, p) => sum + (p.speedMbps ?? 0) * 1e6, 0);
  return {
    customer, ports, capacityBps, source: source as TrafficSource, bucketSeconds,
    range: { label: range.label, from: range.from.toISOString(), to: range.to.toISOString(), hours: range.hours, period: range.period },
    stats: usageStats(series, bucketSeconds, capacityBps),
    points: thin(series),
    daily: range.period ? dailyTotals(series, bucketSeconds, rollupTimeZone()) : null,
  };
}

/** Every customer with linked ports, with their figures over the range. */
export async function customersUsage(organizationId: string, range: UsageRange) {
  const ports = await linkedPorts(organizationId);
  const { source, bucketSeconds } = sourceFor(range.hours, range.from, range.to);
  const rows = await loadTrafficBuckets(ports.map((p) => p.id), range.from, range.to, source, bucketSeconds);
  const ids = [...new Set(ports.map((p) => p.customerId))];
  const customers = ids.length ? await prisma.customer.findMany({ where: { id: { in: ids }, organizationId }, select: { id: true, accountRef: true, name: true, status: true } }) : [];
  return customers.map((customer) => {
    const own = ports.filter((p) => p.customerId === customer.id);
    const capacityBps = own.reduce((sum, p) => sum + (p.speedMbps ?? 0) * 1e6, 0);
    const series = customerSeries(rows, new Map(own.map((p) => [p.id, p.pollIntervalSec])), bucketSeconds);
    return { customer, ports: own, capacityBps, stats: usageStats(series, bucketSeconds, capacityBps) };
  }).sort((a, b) => (b.stats.p95DownBps ?? -1) - (a.stats.p95DownBps ?? -1) || a.customer.name.localeCompare(b.customer.name));
}

// --- Share links ------------------------------------------------------------------

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(24).toString("base64url");

/** The link behind a token, if it is valid now. */
export async function findUsageLink(token: string, now = new Date()) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const link = await prisma.customerUsageLink.findUnique({ where: { tokenHash: hashToken(token) }, include: { organization: { select: { name: true, settings: true } } } });
  if (!link || link.revokedAt || link.expiresAt <= now) return null;
  return link;
}
