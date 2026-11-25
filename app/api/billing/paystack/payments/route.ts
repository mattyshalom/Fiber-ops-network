import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling, UUID } from "@/lib/billing/api";
import { assignPaystack } from "@/lib/billing/paystack-credit";
import { prisma } from "@/lib/prisma";

/** GET /api/billing/paystack/payments?status=UNMATCHED — recent Paystack payments (default: those needing attention first). */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const status = new URL(request.url).searchParams.get("status");
  const rows = await prisma.paystackTransaction.findMany({
    where: { organizationId: session.organizationId, ...(status ? { status } : {}) }, orderBy: [{ createdAt: "desc" }], take: 100,
    select: { reference: true, amountKobo: true, status: true, channel: true, source: true, paidAt: true, detail: true, payerEmail: true, createdAt: true, customer: { select: { id: true, accountRef: true, name: true } } },
  });
  const unmatched = await prisma.paystackTransaction.count({ where: { organizationId: session.organizationId, status: "UNMATCHED" } });
  return NextResponse.json({ payments: rows, unmatched });
}

const schema = z.object({ reference: z.string().min(3).max(120), customerId: z.string().regex(UUID) });

/** POST /api/billing/paystack/payments — assign an unmatched payment to a customer (Customer Support, Accounts, administrators). */
export async function POST(request: Request) {
  const { session, response } = await requireBilling("payments");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose the payment and the customer." }, { status: 400 });
  const customer = await prisma.customer.findFirst({ where: { id: parsed.data.customerId, organizationId: session.organizationId }, select: { accountRef: true, name: true } });
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  try {
    await assignPaystack(session.organizationId, parsed.data.reference, parsed.data.customerId);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to assign." }, { status: 409 });
  }
  await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_PAYMENT_ASSIGNED", entityType: "Customer", entityId: parsed.data.customerId, details: { label: `Paystack payment ${parsed.data.reference} assigned to ${customer.accountRef} · ${customer.name}` } } });
  return NextResponse.json({ ok: true });
}
