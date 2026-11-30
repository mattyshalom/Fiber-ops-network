import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";
import { entryDocument, pdfResponse } from "@/lib/billing/documents";

type Context = { params: Promise<{ entryId: string }> };

/** GET /api/billing/documents/:entryId — the invoice or receipt of a wallet entry, as PDF (docs/p13 T9). */
export async function GET(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { entryId } = await params;
  if (!/^\d{1,18}$/.test(entryId)) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const doc = await entryDocument(session.organizationId, BigInt(entryId));
  if (!doc) return NextResponse.json({ error: "This entry has no invoice or receipt." }, { status: 404 });
  return pdfResponse(doc, new URL(request.url).searchParams.get("inline") === "1");
}
