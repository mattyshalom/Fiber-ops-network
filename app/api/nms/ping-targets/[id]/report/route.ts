import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { pingReport, REPORT_DAYS, reportCsv } from "@/lib/nms/ping-report";

/**
 * GET /api/nms/ping-targets/:id/report?days=1|7|30[&format=csv] — an address's record: outages (when it
 * stopped answering and came back), availability, response time and loss per hour (docs/p12-noc.md §13).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Address not found." }, { status: 404 });
  const url = new URL(request.url);
  const asked = Number(url.searchParams.get("days") ?? 1);
  const days = (REPORT_DAYS as readonly number[]).includes(asked) ? asked : 1;
  const r = await pingReport(session.organizationId, id, days);
  if (!r) return NextResponse.json({ error: "Address not found." }, { status: 404 });
  if (url.searchParams.get("format") === "csv") {
    const name = r.target.address.replaceAll(".", "-");
    return new NextResponse(reportCsv(r), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="ping-watch-${name}-outages.csv"`, "Cache-Control": "no-store" } });
  }
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
}
