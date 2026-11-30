import { NextResponse } from "next/server";
import { entryDocument, pdfResponse } from "@/lib/billing/documents";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string; entryId: string }> };

/** GET /api/my/:orgId/documents/:entryId — the signed-in customer's own invoice or receipt, as PDF (docs/p13 T9). */
export async function GET(request: Request, { params }: Context) {
  const { orgId, entryId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalRead);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (!/^\d{1,18}$/.test(entryId)) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  // Only this customer's own entries: another customer's id answers "not found".
  const doc = await entryDocument(orgId, BigInt(entryId), session.customerId);
  if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  return pdfResponse(doc);
}
