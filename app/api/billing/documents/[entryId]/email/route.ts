import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling } from "@/lib/billing/api";
import { DocumentEmailError, emailDocumentNow } from "@/lib/billing/document-email";

type Context = { params: Promise<{ entryId: string }> };
const schema = z.object({ to: z.string().trim().max(200).nullable().optional() }).strict();

/**
 * POST /api/billing/documents/:entryId/email { to? } — e-mail this invoice or receipt (PDF attached)
 * now, to the customer's address or the one given. Customer Support, Accounts, administrators. Audited.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("payments");
  if (!session) return response;
  const { entryId } = await params;
  if (!/^\d{1,18}$/.test(entryId)) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Enter one valid e-mail address." }, { status: 400 });
  try {
    const r = await emailDocumentNow(session, BigInt(entryId), parsed.data.to || null);
    return NextResponse.json(r, { status: r.status === "SENT" ? 200 : 202 });
  } catch (error) {
    if (error instanceof DocumentEmailError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
