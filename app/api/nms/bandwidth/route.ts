import { NextResponse } from "next/server";
import { z } from "zod";
import { csvCell } from "@/lib/csv";
import { requireNms } from "@/lib/nms/api";
import { columnsFor, computeBandwidth } from "@/lib/nms/bandwidth";
import { loadTrafficBuckets } from "@/lib/nms/buckets";
import { loadNmsSettings, thresholdsFor } from "@/lib/nms/settings";
import { prisma } from "@/lib/prisma";

const querySchema = z.object({
  hours: z.enum(["24", "168", "720"]).default("24").transform(Number),
  format: z.enum(["json", "csv"]).default("json"),
  /** Show this one port as the "total" (the dashboard's port picker) instead of the counted ports. */
  port: z.uuid().optional(),
});

const mbps = (bps: number | null) => (bps === null ? null : Math.round(bps / 1e4) / 100);

/**
 * GET /api/nms/bandwidth?hours=24|168|720 [&format=csv] [&port=<interface id>]
 * Utilisation of every port that keeps history, across all devices: ranking by
 * 95th percentile, heatmap, and the network total over "counts in total" ports
 * (lib/nms/bandwidth.ts). 24 hours from 5-minute buckets of raw readings; 7 and
 * 30 days from the hourly summaries.
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Use hours=24, 168 or 720 (and format=csv for a spreadsheet)." }, { status: 400 });
  const { hours, format, port } = parsed.data;
  const to = new Date();
  const from = new Date(to.getTime() - hours * 3_600_000);
  const raw = hours <= 48;
  const bucketSeconds = raw ? 300 : 3600;

  const ports = (await prisma.nmsInterface.findMany({
    where: { organizationId: session.organizationId, monitored: true, speedMbps: { gt: 0 } },
    select: { id: true, name: true, alias: true, speedMbps: true, countsInTotal: true, deviceId: true, device: { select: { name: true, pollIntervalSec: true } } },
  })).map((p) => ({ id: p.id, deviceId: p.deviceId, deviceName: p.device.name, name: p.name, alias: p.alias, speedMbps: p.speedMbps!, countsInTotal: p.countsInTotal, pollIntervalSec: p.device.pollIntervalSec }));
  // One port chosen on the dashboard: it alone makes up the "total" (other figures are unchanged).
  const selected = port ? ports.find((p) => p.id === port) ?? null : null;
  if (port && !selected) return NextResponse.json({ error: "That port is not monitored with traffic history." }, { status: 404 });
  const counted = selected ? ports.map((p) => ({ ...p, countsInTotal: p.id === selected.id })) : ports;
  const ids = ports.map((p) => p.id);

  const rows = await loadTrafficBuckets(ids, from, to, raw ? "RAW" : "HOUR", bucketSeconds);
  const result = computeBandwidth(counted, rows, { from, to, bucketSeconds, columns: columnsFor(hours) });
  // The ports' own "counts in total" setting, whatever is selected.
  if (selected) for (const p of result.ports) p.countsInTotal = ports.find((x) => x.id === p.id)!.countsInTotal;
  const limitPct = thresholdsFor(await loadNmsSettings(session.organizationId)).utilizationPct;

  if (format === "csv") {
    const header = ["Device", "Port", "Description", "Speed (Mb/s)", "95th percentile utilisation %", "Average utilisation %", "Peak utilisation %", "95th percentile in (Mb/s)", "95th percentile out (Mb/s)", "Average in (Mb/s)", "Average out (Mb/s)", "Data in (GB)", "Data out (GB)", "Counts in total"];
    const lines = result.ports.map((p) => [p.deviceName, p.name, p.alias ?? "", p.speedMbps, p.p95Pct, p.avgPct, p.peakPct, mbps(p.p95InBps), mbps(p.p95OutBps), mbps(p.avgInBps), mbps(p.avgOutBps), Math.round(p.bytesIn / 1e7) / 100, Math.round(p.bytesOut / 1e7) / 100, p.countsInTotal ? "yes" : "no"].map(csvCell).join(","));
    const label = hours === 24 ? "24h" : hours === 168 ? "7d" : "30d";
    return new NextResponse(`﻿${[header.join(","), ...lines].join("\r\n")}\r\n`, {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="fiberops-bandwidth-${label}.csv"`, "Cache-Control": "no-store" },
    });
  }
  return NextResponse.json({ hours, from: from.toISOString(), to: to.toISOString(), bucketSeconds, source: raw ? "RAW" : "HOUR", limitPct, ...result,
    selected: selected ? { id: selected.id, deviceId: selected.deviceId, deviceName: selected.deviceName, name: selected.name, alias: selected.alias, speedMbps: selected.speedMbps } : null });
}
