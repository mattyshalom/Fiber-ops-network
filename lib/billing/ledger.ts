import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** Wallet balances (docs/p9-billing.md §4): the sum of a customer's ledger, in kobo. */
export async function balances(customerIds: string[], db: Prisma.TransactionClient = prisma) {
  if (!customerIds.length) return new Map<string, number>();
  const rows = await db.ledgerEntry.groupBy({ by: ["customerId"], where: { customerId: { in: customerIds } }, _sum: { amountKobo: true } });
  return new Map(rows.map((r) => [r.customerId, r._sum.amountKobo ?? 0]));
}
export async function balanceOf(customerId: string, db: Prisma.TransactionClient = prisma) {
  return (await balances([customerId], db)).get(customerId) ?? 0;
}

/** Serialize wallet changes for one customer (payments, renewals) inside a transaction. */
export async function lockCustomer(tx: Prisma.TransactionClient, customerId: string) {
  await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId}::uuid FOR UPDATE`;
}

export const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const METHODS = ["CASH", "TRANSFER", "POS", "PAYSTACK", "OTHER"] as const;

export type PaymentInput = { organizationId: string; customerId: string; amountKobo: number; method: (typeof METHODS)[number]; reference: string; note?: string | null; actorId: string | null };
export type PaymentResult = { entryId: bigint; duplicate: boolean };

/**
 * Credit a payment once per reference. The same reference again for the same
 * customer and amount is a repeat (a resent webhook, a double click) and is
 * ignored; with a different customer or amount it is refused.
 */
export async function recordPayment(input: PaymentInput): Promise<PaymentResult> {
  return prisma.$transaction(async (tx) => {
    await lockCustomer(tx, input.customerId);
    const existing = await tx.ledgerEntry.findUnique({ where: { organizationId_reference: { organizationId: input.organizationId, reference: input.reference } } });
    if (existing) {
      if (existing.customerId === input.customerId && existing.amountKobo === input.amountKobo && existing.kind === "PAYMENT") return { entryId: existing.id, duplicate: true };
      throw new Error(`Reference ${input.reference} is already used for another payment.`);
    }
    const entry = await tx.ledgerEntry.create({ data: {
      organizationId: input.organizationId, customerId: input.customerId, kind: "PAYMENT", amountKobo: input.amountKobo, method: input.method, reference: input.reference,
      description: `Payment ${naira(input.amountKobo)} (${input.method.toLowerCase()})${input.note ? ` · ${input.note}` : ""}`, actorId: input.actorId,
    } });
    await tx.auditEvent.create({ data: { organizationId: input.organizationId, actorId: input.actorId, action: "BILLING_PAYMENT_RECORDED", entityType: "Customer", entityId: input.customerId,
      details: { label: `Payment ${naira(input.amountKobo)} by ${input.method.toLowerCase()} (${input.reference})`, amountKobo: input.amountKobo, method: input.method, reference: input.reference } } });
    return { entryId: entry.id, duplicate: false };
  });
}
