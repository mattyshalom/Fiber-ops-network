import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { availabilityReport, resolveRange } from "@/lib/nms/availability-report";
import { csvCell } from "@/lib/csv";

const querySchema = z.object({
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  days: z.coerce.number().int().min(1).max(366).optional(),
  format: z.enum(["json", "csv"]).default("json"),
});

const minutes = (ms: number | null) => (ms === null ? null : Math.round(ms / 60_000));

/**
 * GET /api/nms/reports/availability?period=YYYY-MM | ?days=30 [&format=csv]
 * Availability of every device and of every port that keeps history, excluding
 * planned maintenance (lib/nms/availability.ts). Everyone who can see monitoring.
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Use period=YYYY-MM or days=1–366 (and format=csv for a spreadsheet)." }, { status: 400 });
  const range = resolveRange({ period: parsed.data.period, days: parsed.data.days });
  if (range.from >= range.to) return NextResponse.json({ error: "That period has not started yet." }, { status: 400 });
  const report = await availabilityReport(session.organizationId, range);
  if (parsed.data.format === "json") return NextResponse.json(report);

  const header = ["Type", "Device", "Port", "Availability % (excl. planned)", "Availability % (all)", "Unplanned downtime (min)", "Planned downtime (min)", "Outages", "Longest outage (min)", "Mean time to restore (min)", "Monitored from"];
  const row = (cells: Array<string | number | null>) => cells.map(csvCell).join(",");
  const lines = [
    ...report.devices.map((d) => row(["Device", d.name, "", d.summary.availabilityPct, d.summary.availabilityAllPct, minutes(d.summary.unplannedMs), minutes(d.summary.plannedMs), d.summary.outages, minutes(d.summary.longestMs), minutes(d.summary.mttrMs), d.monitoredFrom.slice(0, 16).replace("T", " ")])),
    ...report.ports.map((p) => row(["Port", p.deviceName, p.alias ? `${p.name} (${p.alias})` : p.name, p.summary.availabilityPct, p.summary.availabilityAllPct, minutes(p.summary.unplannedMs), minutes(p.summary.plannedMs), p.summary.outages, minutes(p.summary.longestMs), minutes(p.summary.mttrMs), ""])),
  ];
  const name = report.range.period ?? `last-${report.range.days}-days`;
  return new NextResponse(`﻿${[header.join(","), ...lines].join("\r\n")}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="fiberops-availability-${name}.csv"`, "Cache-Control": "no-store" },
  });
}
