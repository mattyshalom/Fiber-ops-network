import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling, UUID } from "@/lib/billing/api";
import { balanceOf, METHODS, recordPayment } from "@/lib/billing/ledger";
import { runBilling } from "@/lib/billing/run";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };
/** Above this, a payment taken at the office needs an administrator (a second pair of eyes). */
const APPROVAL_LIMIT_KOBO = 100_000 * 100;

const schema = z.object({
  amountKobo: z.number().int().min(100).max(1_000_000_000),
  method: z.enum(METHODS).exclude(["PAYSTACK"]),
  /** Receipt / teller / transfer reference; generated when left out. */
  reference: z.string().trim().min(3).max(80).optional(),
  note: z.string().trim().max(200).optional(),
});

/**
 * POST /api/billing/customers/:id/payments — a payment received at the office
 * or by bank transfer (Customer Support, administrators). The wallet is
 * credited once per reference, then the billing cycle runs for the customer:
 * due services renew and suspended ones reconnect at once (in live mode).
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("payments");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid payment." }, { status: 400 });
  const customer = await prisma.customer.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true } });
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  if (parsed.data.amountKobo > APPROVAL_LIMIT_KOBO && !isAdminRole(session.role)) {
    return NextResponse.json({ error: "Payments above ₦100,000 must be recorded by an administrator." }, { status: 403 });
  }
  const reference = parsed.data.reference ?? `OFFICE-${new Date().toISOString().slice(0, 10)}-${randomBytes(4).toString("hex").toUpperCase()}`;
  let payment;
  try {
    payment = await recordPayment({ organizationId: session.organizationId, customerId: id, amountKobo: parsed.data.amountKobo, method: parsed.data.method, reference, note: parsed.data.note ?? null, actorId: session.id });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to record the payment." }, { status: 409 });
  }
  const run = payment.duplicate ? null : await runBilling(session.organizationId, { trigger: "PAYMENT", customerId: id, actorId: session.id });
  return NextResponse.json({ duplicate: payment.duplicate, reference, balanceKobo: await balanceOf(id), run: run ? { mode: run.mode, items: run.items } : null }, { status: payment.duplicate ? 200 : 201 });
}
