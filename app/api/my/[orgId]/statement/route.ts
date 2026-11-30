import { NextResponse } from "next/server";
import { pdfResponse, statementDocument } from "@/lib/billing/documents";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { statementRange } from "@/lib/billing/statement-range";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };

/** GET /api/my/:orgId/statement?months=3 (or ?from=&to=) — the signed-in customer's statement as PDF (docs/p13 T9). */
export async function GET(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalRead);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  const range = statementRange(new URL(request.url).searchParams);
  if ("error" in range) return NextResponse.json({ error: range.error }, { status: 400 });
  return pdfResponse(await statementDocument(orgId, session.customerId, range.from, range.to));
}
