import { NextResponse } from "next/server";
import { accountsDay, debtors } from "@/lib/billing/accounts";
import { requireBilling } from "@/lib/billing/api";

/** GET /api/billing/accounts?day=YYYY-MM-DD — the accounts desk: the day and debtors (Accounts, administrators). */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const day = new URL(request.url).searchParams.get("day");
  const [d, owed] = await Promise.all([accountsDay(session.organizationId, day), debtors(session.organizationId)]);
  return NextResponse.json({ ...d, debtors: owed }, { headers: { "Cache-Control": "no-store" } });
}
