import { NextResponse } from "next/server";
import { requireBilling, UUID } from "@/lib/billing/api";
import { pdfResponse, statementDocument } from "@/lib/billing/documents";
import { statementRange } from "@/lib/billing/statement-range";

type Context = { params: Promise<{ id: string }> };

/** GET /api/billing/customers/:id/statement?from=YYYY-MM-DD&to=YYYY-MM-DD (or ?months=3) — a statement as PDF (docs/p13 T9). */
export async function GET(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const range = statementRange(new URL(request.url).searchParams);
  if ("error" in range) return NextResponse.json({ error: range.error }, { status: 400 });
  try {
    return pdfResponse(await statementDocument(session.organizationId, id, range.from, range.to));
  } catch {
    return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  }
}
