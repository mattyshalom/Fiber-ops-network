import { NextResponse } from "next/server";
import { AccountChangeError, applyPhoneChange } from "@/lib/billing/account-changes";
import { requireBilling } from "@/lib/billing/api";

type Context = { params: Promise<{ id: string }> };

/** POST /api/billing/tickets/:id/apply — apply the new phone number a customer asked for (Customer Support, administrators; T9). */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const { id } = await params;
  if (!/^\d{1,18}$/.test(id)) return NextResponse.json({ error: "Request not found." }, { status: 404 });
  try {
    return NextResponse.json(await applyPhoneChange(session.organizationId, BigInt(id), { id: session.id, label: session.name }));
  } catch (error) {
    if (error instanceof AccountChangeError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
