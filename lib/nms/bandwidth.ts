/**
 * Bandwidth across ports and devices (pure; unit-tested). docs/p7-nms.md §21.
 *
 * Input: per port, traffic averaged into time buckets (5 minutes for 24 hours,
 * hourly summaries for 7 and 30 days). Utilisation of a bucket is the busier
 * direction as a share of port speed. Per port: 95th percentile (nearest rank,
 * the usual basis for capacity planning and burstable billing), average, peak,
 * 95th percentile per direction, data volume, and a 24-point trend. Also a heatmap
 * (ports × time) and the network total over the ports marked "counts in total".
 */

export type BandwidthPort = { id: string; deviceId: string; deviceName: string; name: string; alias: string | null; speedMbps: number; countsInTotal: boolean; pollIntervalSec?: number };
/** One bucket of one port: average in / out (b/s) and the highest reading inside it. */
export type BucketRow = { interfaceId: string; t: Date; inBps: number | null; outBps: number | null; maxInBps: number | null; maxOutBps: number | null; samples?: number | null };

/**
 * Seconds of traffic a bucket really covers: its readings × the port's poll interval,
 * never more than the bucket. A bucket only partly measured (the first minutes of a new
 * port, missed polls) then does not count as a full bucket of data. Without a reading
 * count (older callers) the whole bucket is assumed.
 */
export function coveredSeconds(row: BucketRow, bucketSeconds: number, pollIntervalSec: number | undefined) {
  if (!row.samples || !pollIntervalSec) return bucketSeconds;
  return Math.min(bucketSeconds, row.samples * pollIntervalSec);
}

export type PortBandwidth = BandwidthPort & {
  p95Pct: number | null; avgPct: number | null; peakPct: number | null;
  p95InBps: number | null; p95OutBps: number | null; avgInBps: number | null; avgOutBps: number | null;
  bytesIn: number; bytesOut: number; buckets: number; trend: Array<number | null>;
};

export function percentile(values: number[], p: number) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const round = (v: number | null, places = 1) => (v === null ? null : Math.round(v * 10 ** places) / 10 ** places);

/** Heatmap columns per range: hourly for a day, 6-hourly for a week, daily for a month. */
export function columnsFor(hours: number) {
  return hours <= 24 ? hours : hours <= 168 ? Math.round(hours / 6) : Math.round(hours / 24);
}

export function computeBandwidth(ports: BandwidthPort[], rows: BucketRow[], range: { from: Date; to: Date; bucketSeconds: number; columns: number }) {
  const from = range.from.getTime();
  const span = range.to.getTime() - from;
  const byPort = new Map<string, BucketRow[]>();
  for (const r of rows) byPort.set(r.interfaceId, [...(byPort.get(r.interfaceId) ?? []), r]);
  const util = (r: BucketRow, cap: number) => (r.inBps === null && r.outBps === null ? null : (Math.max(r.inBps ?? 0, r.outBps ?? 0) / cap) * 100);
  const slot = (t: Date, count: number) => Math.min(count - 1, Math.max(0, Math.floor(((t.getTime() - from) / span) * count)));

  const heat = new Map<string, Array<{ avg: number | null; peak: number | null }>>();
  const results: PortBandwidth[] = ports.map((port) => {
    const cap = port.speedMbps * 1e6;
    const list = (byPort.get(port.id) ?? []).slice().sort((a, b) => a.t.getTime() - b.t.getTime());
    const utils = list.map((r) => util(r, cap)).filter((v): v is number => v !== null);
    const ins = list.map((r) => r.inBps).filter((v): v is number => v !== null);
    const outs = list.map((r) => r.outBps).filter((v): v is number => v !== null);
    const peaks = list.map((r) => Math.max(r.maxInBps ?? 0, r.maxOutBps ?? 0));
    const groups = (count: number) => {
      const g: number[][] = Array.from({ length: count }, () => []);
      list.forEach((r) => { const u = util(r, cap); if (u !== null) g[slot(r.t, count)].push(u); });
      return g;
    };
    const trend = groups(24).map((g) => round(mean(g)));
    const peakGroups: number[][] = Array.from({ length: range.columns }, () => []);
    list.forEach((r) => peakGroups[slot(r.t, range.columns)].push((Math.max(r.maxInBps ?? 0, r.maxOutBps ?? 0) / cap) * 100));
    heat.set(port.id, groups(range.columns).map((g, i) => ({ avg: round(mean(g)), peak: peakGroups[i].length ? round(Math.max(...peakGroups[i])) : null })));
    return {
      ...port,
      p95Pct: round(percentile(utils, 0.95)), avgPct: round(mean(utils)), peakPct: peaks.length ? round((Math.max(...peaks) / cap) * 100) : null,
      p95InBps: percentile(ins, 0.95), p95OutBps: percentile(outs, 0.95), avgInBps: mean(ins), avgOutBps: mean(outs),
      bytesIn: Math.round(list.reduce((sum, r) => sum + (r.inBps ?? 0) * coveredSeconds(r, range.bucketSeconds, port.pollIntervalSec), 0) / 8),
      bytesOut: Math.round(list.reduce((sum, r) => sum + (r.outBps ?? 0) * coveredSeconds(r, range.bucketSeconds, port.pollIntervalSec), 0) / 8),
      buckets: list.length, trend,
    };
  }).sort((a, b) => (b.p95Pct ?? -1) - (a.p95Pct ?? -1) || a.deviceName.localeCompare(b.deviceName) || a.name.localeCompare(b.name));

  // Network total: sum the counted ports bucket by bucket.
  const counted = new Set(ports.filter((p) => p.countsInTotal).map((p) => p.id));
  const sums = new Map<number, { inBps: number; outBps: number; ports: number }>();
  for (const r of rows) {
    if (!counted.has(r.interfaceId)) continue;
    const key = r.t.getTime();
    const s = sums.get(key) ?? { inBps: 0, outBps: 0, ports: 0 };
    s.inBps += r.inBps ?? 0; s.outBps += r.outBps ?? 0; s.ports += 1;
    sums.set(key, s);
  }
  const total = [...sums.entries()].sort((a, b) => a[0] - b[0]).map(([t, s]) => ({ t: new Date(t).toISOString(), inBps: s.inBps, outBps: s.outBps, ports: s.ports }));
  const columnSeconds = Math.round(span / 1000 / range.columns);
  return {
    ports: results,
    total: { ports: counted.size, points: total, peakInBps: total.length ? Math.max(...total.map((p) => p.inBps)) : null, peakOutBps: total.length ? Math.max(...total.map((p) => p.outBps)) : null,
      p95InBps: percentile(total.map((p) => p.inBps), 0.95), p95OutBps: percentile(total.map((p) => p.outBps), 0.95) },
    heatmap: {
      columnSeconds,
      columns: Array.from({ length: range.columns }, (_, i) => new Date(from + i * columnSeconds * 1000).toISOString()),
      rows: results.map((p) => ({ portId: p.id, cells: heat.get(p.id)! })),
    },
  };
}
