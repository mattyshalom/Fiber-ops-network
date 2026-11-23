import { describe, expect, it } from "vitest";
import { columnsFor, computeBandwidth, percentile, type BandwidthPort, type BucketRow } from "@/lib/nms/bandwidth";

const from = new Date("2026-11-23T00:00:00Z");
const to = new Date("2026-11-24T00:00:00Z");
const at = (minutes: number) => new Date(from.getTime() + minutes * 60_000);
const port = (over: Partial<BandwidthPort>): BandwidthPort => ({ id: "p1", deviceId: "d1", deviceName: "core-1", name: "sfp-sfpplus1", alias: "Transit", speedMbps: 1000, countsInTotal: false, ...over });
const row = (interfaceId: string, minutes: number, inMbps: number, outMbps: number, peakMbps = Math.max(inMbps, outMbps)): BucketRow =>
  ({ interfaceId, t: at(minutes), inBps: inMbps * 1e6, outBps: outMbps * 1e6, maxInBps: peakMbps * 1e6, maxOutBps: outMbps * 1e6 });

describe("percentile", () => {
  it("uses the nearest-rank method", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 0.95)).toBe(95);
    expect(percentile([5], 0.95)).toBe(5);
    expect(percentile([], 0.95)).toBeNull();
  });
});

describe("bandwidth", () => {
  // 20 five-minute buckets: 19 at 100 Mb/s in, one burst of 900 Mb/s (peak 950 inside it).
  const rows = [
    ...Array.from({ length: 19 }, (_, i) => row("p1", i * 5, 100, 20)),
    row("p1", 95, 900, 50, 950),
    row("p2", 0, 300, 400), row("p2", 5, 300, 400),
  ];
  const ports = [port({}), port({ id: "p2", deviceId: "d2", deviceName: "agg-1", name: "ether1", alias: null, speedMbps: 1000, countsInTotal: true })];
  const result = computeBandwidth(ports, rows, { from, to, bucketSeconds: 300, columns: 24 });

  it("ranks ports by 95th percentile and keeps the busier direction", () => {
    const [first, second] = result.ports;
    expect(first.id).toBe("p2"); // 40 % (out is busier) beats the 10 % / one-burst port
    expect(first.p95Pct).toBe(40);
    expect(second).toMatchObject({ id: "p1", p95Pct: 10, peakPct: 95 });
    // A single 5-minute burst does not move the 95th percentile of 20 buckets.
    expect(second.avgPct).toBe(14);
    expect(second.p95InBps).toBe(100e6);
  });

  it("adds up the data volume and builds a trend", () => {
    const p1 = result.ports.find((p) => p.id === "p1")!;
    expect(p1.bytesIn).toBe(Math.round(((19 * 100 + 900) * 1e6 * 300) / 8));
    // A bucket with only 2 readings at a 30 s poll interval covers 60 s, not 300 s.
    const partial = computeBandwidth([port({ pollIntervalSec: 30 })], [{ ...row("p1", 0, 80, 0), samples: 2 }, { ...row("p1", 5, 80, 0), samples: 10 }], { from, to, bucketSeconds: 300, columns: 24 });
    expect(partial.ports[0].bytesIn).toBe(Math.round((80e6 * 60 + 80e6 * 300) / 8));
    expect(p1.trend).toHaveLength(24);
    expect(p1.trend[0]).toBe(10); // first hour: 12 buckets at 10 %
    expect(p1.trend[1]).toBe(20); // second hour: 7 at 10 % and the 90 % burst
  });

  it("totals only the ports that count, bucket by bucket", () => {
    expect(result.total.ports).toBe(1);
    expect(result.total.points).toEqual([
      { t: at(0).toISOString(), inBps: 300e6, outBps: 400e6, ports: 1 },
      { t: at(5).toISOString(), inBps: 300e6, outBps: 400e6, ports: 1 },
    ]);
    expect(result.total.p95OutBps).toBe(400e6);
  });

  it("builds heatmap cells per column, with no data marked as null", () => {
    expect(result.heatmap.columns).toHaveLength(24);
    const p1 = result.heatmap.rows.find((r) => r.portId === "p1")!;
    expect(p1.cells[0].avg).toBe(10);
    expect(p1.cells[1]).toEqual({ avg: 20, peak: 95 }); // (7 × 10 % + 90 %) / 8
    expect(p1.cells[5]).toEqual({ avg: null, peak: null });
  });

  it("chooses heatmap columns by range", () => {
    expect(columnsFor(24)).toBe(24);
    expect(columnsFor(168)).toBe(28);
    expect(columnsFor(720)).toBe(30);
  });

  it("handles ports without data", () => {
    const empty = computeBandwidth([port({ id: "x" })], [], { from, to, bucketSeconds: 300, columns: 24 });
    expect(empty.ports[0]).toMatchObject({ p95Pct: null, avgPct: null, peakPct: null, bytesIn: 0, buckets: 0 });
    expect(empty.total).toMatchObject({ ports: 0, points: [], peakInBps: null });
  });
});
