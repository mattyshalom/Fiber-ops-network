import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling, UUID } from "@/lib/billing/api";
import { chargeFor } from "@/lib/billing/cycle";
import { balanceOf } from "@/lib/billing/ledger";
import { createCustomer, createDedicatedAccount, initialize, loadPaystack } from "@/lib/billing/paystack";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.discriminatedUnion("action", [
  /** A checkout link for the customer (sent by WhatsApp / SMS / e-mail). Amount defaults to what they owe for one renewal. */
  z.object({ action: z.literal("link"), amountKobo: z.number().int().min(10_000).max(1_000_000_000).optional() }),
  /** Their own bank account number: transfers to it are credited automatically. */
  z.object({ action: z.literal("account") }),
]);

/** POST /api/billing/customers/:id/paystack — payment link or dedicated bank account (Customer Support, administrators). */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  const customer = await prisma.customer.findFirst({ where: { id, organizationId: session.organizationId }, include: { paystack: true, subscriptions: { where: { status: { not: "TERMINATED" } }, include: { plan: true } } } });
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const { secretKey, dvaBank } = await loadPaystack(session.organizationId);
  if (!secretKey) return NextResponse.json({ error: "Set up Paystack first (Subscribers → Billing cycle → Paystack)." }, { status: 409 });
  if (!customer.email) return NextResponse.json({ error: "Paystack needs the customer's e-mail address. Add it first." }, { status: 400 });

  try {
    if (parsed.data.action === "link") {
      const owed = customer.subscriptions.reduce((sum, s) => sum + chargeFor(s.plan), 0) - (await balanceOf(id));
      const amountKobo = parsed.data.amountKobo ?? Math.max(10_000, owed);
      const reference = `FO-${customer.accountRef.replace(/[^A-Za-z0-9]/g, "").slice(0, 16)}-${randomBytes(5).toString("hex")}`;
      const origin = new URL(request.url).origin;
      const r = await initialize(secretKey, { email: customer.email, amountKobo, reference, callbackUrl: `${origin}/paused/${session.organizationId}`, metadata: { customerId: id, organizationId: session.organizationId, accountRef: customer.accountRef } });
      await prisma.paystackTransaction.create({ data: { organizationId: session.organizationId, reference, customerId: id, amountKobo, status: "INITIALIZED", source: "CHECKOUT", payerEmail: customer.email } });
      return NextResponse.json({ url: r.authorization_url, reference, amountKobo });
    }
    let code = customer.paystack?.customerCode;
    if (!code) {
      const [first, ...rest] = customer.name.trim().split(/\s+/);
      code = (await createCustomer(secretKey, { email: customer.email, firstName: first || customer.accountRef, lastName: rest.join(" ") || customer.accountRef, phone: customer.phone })).customer_code;
      await prisma.paystackCustomer.create({ data: { organizationId: session.organizationId, customerId: id, customerCode: code } });
    }
    const account = await createDedicatedAccount(secretKey, code, dvaBank);
    const saved = await prisma.paystackCustomer.update({ where: { customerId: id }, data: { accountNumber: account.account_number ?? null, accountName: account.account_name ?? null, bankName: account.bank?.name ?? null } });
    await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_PAYSTACK_ACCOUNT", entityType: "Customer", entityId: id, details: { label: `${customer.accountRef} · ${customer.name}: dedicated account ${saved.bankName ?? ""} ${saved.accountNumber ?? "(pending)"}` } } });
    return NextResponse.json({ bankName: saved.bankName, accountNumber: saved.accountNumber, accountName: saved.accountName });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Paystack request failed." }, { status: 502 });
  }
}
