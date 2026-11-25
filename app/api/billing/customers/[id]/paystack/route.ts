import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling, UUID } from "@/lib/billing/api";
import { dedicatedAccount, PaystackActionError, paymentLink } from "@/lib/billing/paystack-actions";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.discriminatedUnion("action", [
  /** A checkout link for the customer (sent by WhatsApp / e-mail). Amount defaults to what they owe for one renewal. */
  z.object({ action: z.literal("link"), amountKobo: z.number().int().min(10_000).max(1_000_000_000).optional() }),
  /** Their own bank account number: transfers to it are credited automatically. */
  z.object({ action: z.literal("account") }),
]);

/** POST /api/billing/customers/:id/paystack — payment link or dedicated bank account (Customer Support, administrators). */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("payments");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  try {
    if (parsed.data.action === "link") {
      return NextResponse.json(await paymentLink(session.organizationId, id, { amountKobo: parsed.data.amountKobo, callbackUrl: `${new URL(request.url).origin}/my/${session.organizationId}` }));
    }
    const account = await dedicatedAccount(session.organizationId, id);
    if (account.created) {
      await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_PAYSTACK_ACCOUNT", entityType: "Customer", entityId: id, details: { label: `Dedicated account ${account.bankName ?? ""} ${account.accountNumber ?? "(pending)"}` } } });
    }
    return NextResponse.json(account);
  } catch (error) {
    if (error instanceof PaystackActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Paystack request failed." }, { status: 502 });
  }
}
