import { NextResponse } from "next/server";
import { z } from "zod";
import { csvCell } from "@/lib/csv";
import { requireNms, UUID } from "@/lib/nms/api";
import { customerUsage, resolveUsageRange } from "@/lib/nms/customer-usage";

type Context = { params: Promise<{ customerId: string }> };
const schema = z.object({
  hours: z.enum(["24", "168", "720", "8760"]).transform(Number).optional(),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  format: z.enum(["json", "csv"]).default("json"),
});
const mbps = (bps: number | null) => (bps === null ? "" : (Math.round(bps / 1e4) / 100).toString());

/**
 * GET /api/nms/customers/:customerId/usage?hours=24|168|720|8760 | period=YYYY-MM [&format=csv]
 * One customer's download / upload over time, with statistics and their ports.
 */
export async function GET(request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { customerId } = await params;
  if (!UUID.test(customerId)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Use hours=24, 168, 720 or 8760, or period=YYYY-MM." }, { status: 400 });
  const range = resolveUsageRange({ hours: parsed.data.hours, period: parsed.data.period });
  if (range.from >= range.to) return NextResponse.json({ error: "That month has not started yet." }, { status: 400 });
  const usage = await customerUsage(session.organizationId, customerId, range);
  if (!usage) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  if (parsed.data.format === "json") return NextResponse.json(usage);

  const s = usage.stats;
  const lines = [
    ["Customer", `${usage.customer.accountRef} · ${usage.customer.name}`], ["Period", usage.range.label],
    ["Download average (Mb/s)", mbps(s.avgDownBps)], ["Download 95th percentile (Mb/s)", mbps(s.p95DownBps)], ["Download peak (Mb/s)", mbps(s.peakDownBps)], ["Downloaded (GB)", (Math.round(s.bytesDown / 1e7) / 100).toString()],
    ["Upload average (Mb/s)", mbps(s.avgUpBps)], ["Upload 95th percentile (Mb/s)", mbps(s.p95UpBps)], ["Upload peak (Mb/s)", mbps(s.peakUpBps)], ["Uploaded (GB)", (Math.round(s.bytesUp / 1e7) / 100).toString()],
    [],
    ["Time", "Download (Mb/s)", "Upload (Mb/s)"],
    ...usage.points.map((p) => [p.t.slice(0, 16).replace("T", " "), mbps(p.downBps), mbps(p.upBps)]),
  ].map((row) => row.map(csvCell).join(","));
  const name = `${usage.customer.accountRef}-${usage.range.period ?? `${usage.range.hours}h`}`.replace(/[^A-Za-z0-9_-]+/g, "-");
  return new NextResponse(`﻿${lines.join("\r\n")}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="usage-${name}.csv"`, "Cache-Control": "no-store" },
  });
}
