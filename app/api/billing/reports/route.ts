import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";
import { monthlyReport, parseMonth, reportCsv } from "@/lib/billing/reports";

/**
 * GET /api/billing/reports?month=YYYY-MM[&format=csv] — the monthly revenue and
 * collections report (administrators; docs/p9-billing.md §22). Default: this month.
 */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const url = new URL(request.url);
  const raw = url.searchParams.get("month");
  if (raw && !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return NextResponse.json({ error: "Month must look like 2026-11." }, { status: 400 });
  const { year, month } = parseMonth(raw);
  const report = await monthlyReport(session.organizationId, year, month);
  if (url.searchParams.get("format") === "csv") {
    return new Response(reportCsv(report), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="revenue-${report.month}.csv"`, "Cache-Control": "no-store" } });
  }
  return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
}
