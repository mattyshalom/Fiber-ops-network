import { describe, expect, it } from "vitest";
import type { BucketRow } from "@/lib/nms/bandwidth";
import { customerSeries, dailyTotals, hashToken, newToken, resolveUsageRange, thin, usageStats } from "@/lib/nms/customer-usage";

const t0 = new Date("2026-11-22T22:00:00Z"); // 23:00 in Lagos
const row = (id: string, minutes: number, inMbps: number, outMbps: number): BucketRow => ({ interfaceId: id, t: new Date(t0.getTime() + minutes * 60_000), inBps: inMbps * 1e6, outBps: outMbps * 1e6, maxInBps: inMbps * 1.5e6, maxOutBps: outMbps * 1.5e6 });

describe("customer usage", () => {
  it("download is what leaves our port, upload what arrives; several ports add up", () => {
    const rows = [row("a", 0, 10, 80), row("b", 0, 5, 20), row("a", 5, 10, 60), row("other", 0, 999, 999)];
    const series = customerSeries(rows, new Set(["a", "b"]));
    expect(series.map((s) => [s.down / 1e6, s.up / 1e6])).toEqual([[100, 15], [60, 10]]);
    expect(series[0].peakDown).toBe(150e6);
  });

  it("figures: now, average, 95th percentile, highest, data used and share of speed", () => {
    const rows = Array.from({ length: 20 }, (_, i) => row("a", i * 5, 10, i === 19 ? 900 : 100));
    const stats = usageStats(customerSeries(rows, new Set(["a"])), 300, 1e9);
    expect(stats.nowDownBps).toBe(900e6);
    expect(stats.p95DownBps).toBe(100e6); // one 5-minute burst out of 20 does not move it
    expect(stats.peakDownBps).toBe(1350e6);
    expect(stats.avgDownBps).toBe(140e6);
    expect(stats.bytesDown).toBe(Math.round((19 * 100e6 + 900e6) * 300 / 8));
    expect(stats.p95UtilPct).toBe(10);
    expect(usageStats([], 300, 0)).toMatchObject({ nowDownBps: null, p95DownBps: null, bytesDown: 0, p95UtilPct: null });
  });

  it("data used counts only the time the readings cover, not a whole bucket", () => {
    // A port first polled 2½ minutes ago: 3 readings at a 60 s interval in a 5-minute bucket.
    const partial = { ...row("a", 0, 10, 400), samples: 3 };
    const full = { ...row("a", 5, 10, 400), samples: 10 }; // more readings than fit: capped at 300 s
    const stats = usageStats(customerSeries([partial, full], new Map([["a", 60]]), 300), 300, 1e9);
    expect(stats.bytesDown).toBe(Math.round((400e6 * 180) / 8 + (400e6 * 300) / 8));
    expect(stats.avgDownBps).toBe(400e6); // rates are unaffected
    // Hourly summaries: 12 readings × 60 s = 12 minutes of an hour.
    const hourly = usageStats(customerSeries([{ ...row("a", 0, 0, 100), samples: 12 }], new Map([["a", 60]]), 3600), 3600, 1e9);
    expect(hourly.bytesDown).toBe(Math.round((100e6 * 720) / 8));
    const days = dailyTotals(customerSeries([partial], new Map([["a", 60]]), 300), 300, "Africa/Lagos");
    expect(days[0].bytesDown).toBe(Math.round((400e6 * 180) / 8));
  });

  it("thins long series for the chart by averaging neighbours", () => {
    const rows = Array.from({ length: 720 }, (_, i) => row("a", i * 60, 0, i % 2 ? 20 : 10));
    const points = thin(customerSeries(rows, new Set(["a"])), 240);
    expect(points).toHaveLength(240);
    expect(points[0].downBps).toBeCloseTo(13.33e6, -4);
  });

  it("adds up each local day (Lagos midnight is 23:00 UTC)", () => {
    const rows = [row("a", 0, 0, 80), row("a", 30, 0, 80), row("a", 70, 0, 40)]; // 23:00, 23:30 on the 22nd; 00:10 on the 23rd
    const days = dailyTotals(customerSeries(rows, new Set(["a"])), 300, "Africa/Lagos");
    expect(days.map((d) => d.day)).toEqual(["2026-11-22", "2026-11-23"]);
    expect(days[0].bytesDown).toBe(Math.round((160e6 * 300) / 8));
    expect(days[1].peakDownBps).toBe(60e6);
  });

  it("resolves ranges: hours, or a month in the organization's time zone", () => {
    const now = new Date("2026-11-23T10:00:00Z");
    expect(resolveUsageRange({ hours: 168 }, now)).toMatchObject({ hours: 168, period: null, label: "Last 7 days" });
    const month = resolveUsageRange({ period: "2026-10" }, now, "Africa/Lagos");
    expect(month.from.toISOString()).toBe("2026-09-30T23:00:00.000Z");
    expect(month.to.toISOString()).toBe("2026-10-31T23:00:00.000Z");
    const current = resolveUsageRange({ period: "2026-11" }, now, "Africa/Lagos");
    expect(current.to).toEqual(now);
  });

  it("makes unguessable link tokens and stores only their hash", () => {
    const a = newToken(); const b = newToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).not.toContain(a);
  });
});
