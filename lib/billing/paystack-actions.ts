import { randomBytes } from "node:crypto";
import { chargeFor } from "@/lib/billing/cycle";
import { balanceOf } from "@/lib/billing/ledger";
import { createCustomer, createDedicatedAccount, initialize, loadPaystack } from "@/lib/billing/paystack";
import { prisma } from "@/lib/prisma";

/** Paystack actions shared by staff (customer wallet) and the customer page (docs/p9-billing.md §16–17). */

export class PaystackActionError extends Error { constructor(message: string, readonly status: number) { super(message); } }

async function context(organizationId: string, customerId: string) {
  const customer = await prisma.customer.findFirst({ where: { id: customerId, organizationId }, include: { paystack: true, subscriptions: { where: { status: { not: "TERMINATED" } }, include: { plan: true } } } });
  if (!customer) throw new PaystackActionError("Customer not found.", 404);
  const { secretKey, dvaBank } = await loadPaystack(organizationId);
  if (!secretKey) throw new PaystackActionError("Online payment is not set up yet.", 409);
  if (!customer.email) throw new PaystackActionError("An e-mail address is needed for Paystack. Add it first.", 400);
  return { customer, secretKey, dvaBank };
}

/** What the customer owes for one renewal of their services, less the wallet (never below ₦100). */
export async function amountOwed(customerId: string, subscriptions: Array<{ plan: { priceKobo: number; vatPercent: number; vatInclusive: boolean } }>) {
  return Math.max(10_000, subscriptions.reduce((sum, s) => sum + chargeFor(s.plan), 0) - (await balanceOf(customerId)));
}

export async function paymentLink(organizationId: string, customerId: string, options: { amountKobo?: number; callbackUrl?: string } = {}) {
  const { customer, secretKey } = await context(organizationId, customerId);
  const amountKobo = options.amountKobo ?? await amountOwed(customerId, customer.subscriptions);
  const reference = `FO-${customer.accountRef.replace(/[^A-Za-z0-9]/g, "").slice(0, 16)}-${randomBytes(5).toString("hex")}`;
  const r = await initialize(secretKey, { email: customer.email!, amountKobo, reference, callbackUrl: options.callbackUrl, metadata: { customerId, organizationId, accountRef: customer.accountRef } });
  await prisma.paystackTransaction.create({ data: { organizationId, reference, customerId, amountKobo, status: "INITIALIZED", source: "CHECKOUT", payerEmail: customer.email } });
  return { url: r.authorization_url, reference, amountKobo };
}

export async function dedicatedAccount(organizationId: string, customerId: string) {
  const { customer, secretKey, dvaBank } = await context(organizationId, customerId);
  if (customer.paystack?.accountNumber) return { bankName: customer.paystack.bankName, accountNumber: customer.paystack.accountNumber, accountName: customer.paystack.accountName, created: false };
  let code = customer.paystack?.customerCode;
  if (!code) {
    const [first, ...rest] = customer.name.trim().split(/\s+/);
    code = (await createCustomer(secretKey, { email: customer.email!, firstName: first || customer.accountRef, lastName: rest.join(" ") || customer.accountRef, phone: customer.phone })).customer_code;
    await prisma.paystackCustomer.create({ data: { organizationId, customerId, customerCode: code } });
  }
  const account = await createDedicatedAccount(secretKey, code, dvaBank);
  const saved = await prisma.paystackCustomer.update({ where: { customerId }, data: { accountNumber: account.account_number ?? null, accountName: account.account_name ?? null, bankName: account.bank?.name ?? null } });
  return { bankName: saved.bankName, accountNumber: saved.accountNumber, accountName: saved.accountName, created: true };
}
