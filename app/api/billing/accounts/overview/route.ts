import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";
import { accountsOverview } from "@/lib/billing/overview";
import { parseMonth } from "@/lib/billing/reports";

/** GET /api/billing/accounts/overview?month=YYYY-MM — the accounts overview for a month (Accounts, administrators). */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const raw = new URL(request.url).searchParams.get("month");
  if (raw && !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return NextResponse.json({ error: "Month must look like 2026-12." }, { status: 400 });
  const { year, month } = parseMonth(raw);
  return NextResponse.json(await accountsOverview(session.organizationId, year, month), { headers: { "Cache-Control": "no-store" } });
}
