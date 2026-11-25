import { NextResponse } from "next/server";
import { DAY_RE, ledgerCsv } from "@/lib/billing/accounts";
import { requireBilling } from "@/lib/billing/api";

/** GET /api/billing/accounts/export?from=YYYY-MM-DD&to=YYYY-MM-DD — ledger entries as CSV (Accounts, administrators). */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const url = new URL(request.url);
  const from = url.searchParams.get("from") ?? ""; const to = url.searchParams.get("to") ?? "";
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) return NextResponse.json({ error: "Choose a from and to day (from before to)." }, { status: 400 });
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 366) return NextResponse.json({ error: "At most one year at a time." }, { status: 400 });
  const r = await ledgerCsv(session.organizationId, from, to);
  return new NextResponse(r.csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="ledger-${r.from}-to-${r.to}.csv"`, "Cache-Control": "no-store" } });
}
