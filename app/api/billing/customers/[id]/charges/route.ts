import { NextResponse } from "next/server";
import { AccountChangeError, addCharge, chargeSchema } from "@/lib/billing/account-changes";
import { requireBilling, UUID } from "@/lib/billing/api";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/billing/customers/:id/charges { category, description, serial?, amountKobo, vatPercent?, subscriptionId? }
 * A one-off charge (equipment sale, work, other) to the customer's wallet, with an invoice
 * (docs/p13 T9). Accounts and administrators; audited.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = chargeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the charge." }, { status: 400 });
  try {
    const entry = await addCharge(session.organizationId, id, parsed.data, { id: session.id, label: session.name });
    return NextResponse.json({ id: entry.id.toString(), docNumber: entry.docNumber }, { status: 201 });
  } catch (error) {
    if (error instanceof AccountChangeError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
