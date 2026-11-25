import { recordPayment } from "@/lib/billing/ledger";
import { loadPaystack, successfulSince, verify, type PaystackTxn } from "@/lib/billing/paystack";
import { runBilling } from "@/lib/billing/run";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Turning a Paystack payment into wallet credit (docs/p9-billing.md §5), from a
 * webhook or from reconciliation — the same path, so a payment is credited
 * exactly once whichever arrives first. Every payment is confirmed with
 * Paystack's verify API before crediting (a webhook alone is never trusted for
 * the amount). Matching: our checkout's metadata.customerId, else the customer
 * of the dedicated account (Paystack customer code). Unmatched payments are
 * kept for staff to assign.
 */

export type CreditOutcome = { reference: string; status: "CREDITED" | "ALREADY" | "UNMATCHED" | "FAILED" | "IGNORED"; customerId?: string; detail?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function metadataCustomer(metadata: unknown) {
  const m = typeof metadata === "string" ? (() => { try { return JSON.parse(metadata); } catch { return null; } })() : metadata;
  const id = (m as { customerId?: unknown } | null)?.customerId;
  return typeof id === "string" && UUID.test(id) ? id : null;
}

export async function creditPaystack(organizationId: string, reference: string, source: "WEBHOOK" | "RECONCILE", known?: PaystackTxn): Promise<CreditOutcome> {
  const existing = await prisma.paystackTransaction.findUnique({ where: { reference } });
  if (existing && existing.organizationId !== organizationId) return { reference, status: "IGNORED", detail: "Reference belongs to another organization." };
  if (existing?.status === "CREDITED") return { reference, status: "ALREADY", customerId: existing.customerId ?? undefined };
  const { secretKey } = await loadPaystack(organizationId);
  if (!secretKey) return { reference, status: "FAILED", detail: "Paystack is not set up." };

  const txn = known && source === "RECONCILE" ? known : await verify(secretKey, reference);
  const amountKobo = Number(txn.amount);
  const base = { organizationId, reference, amountKobo, channel: txn.channel ?? null, paidAt: txn.paid_at ? new Date(txn.paid_at) : null, payerEmail: txn.customer?.email ?? null, source };
  const keep = (status: string, detail: string | null, customerId: string | null = null) => prisma.paystackTransaction.upsert({ where: { reference }, create: { ...base, status, detail, customerId }, update: { status, detail, customerId, amountKobo, channel: base.channel, paidAt: base.paidAt, payerEmail: base.payerEmail } });

  if (txn.status !== "success") { await keep("FAILED", `Paystack status: ${txn.status}`); return { reference, status: "FAILED", detail: `Paystack status: ${txn.status}` }; }
  if (txn.currency !== "NGN" || !Number.isInteger(amountKobo) || amountKobo <= 0) { await keep("UNMATCHED", `Unexpected amount or currency (${txn.currency} ${txn.amount})`); return { reference, status: "UNMATCHED", detail: "Unexpected amount or currency." }; }

  let customerId = existing?.customerId ?? metadataCustomer(txn.metadata);
  if (customerId && !await prisma.customer.findFirst({ where: { id: customerId, organizationId }, select: { id: true } })) customerId = null;
  if (!customerId && txn.customer?.customer_code) customerId = (await prisma.paystackCustomer.findFirst({ where: { organizationId, customerCode: txn.customer.customer_code }, select: { customerId: true } }))?.customerId ?? null;
  if (!customerId) { await keep("UNMATCHED", "No customer found for this payment (not from our checkout, not a dedicated account)."); return { reference, status: "UNMATCHED", detail: "No matching customer." }; }

  const payment = await recordPayment({ organizationId, customerId, amountKobo, method: "PAYSTACK", reference: `PSTK-${reference}`, note: txn.channel === "dedicated_nuban" ? "bank transfer to dedicated account" : txn.channel ?? null, actorId: null });
  await keep("CREDITED", null, customerId);
  if (!payment.duplicate) await runBilling(organizationId, { trigger: "PAYMENT", customerId });
  return { reference, status: payment.duplicate ? "ALREADY" : "CREDITED", customerId };
}

/** Assign an unmatched payment to a customer (staff), crediting it once. */
export async function assignPaystack(organizationId: string, reference: string, customerId: string) {
  const row = await prisma.paystackTransaction.findFirst({ where: { organizationId, reference } });
  if (!row) throw new Error("Payment not found.");
  if (row.status === "CREDITED") throw new Error("That payment is already credited.");
  if (row.status !== "UNMATCHED") throw new Error("Only unmatched payments can be assigned.");
  await prisma.paystackTransaction.update({ where: { reference }, data: { customerId } });
  const payment = await recordPayment({ organizationId, customerId, amountKobo: row.amountKobo, method: "PAYSTACK", reference: `PSTK-${reference}`, note: "assigned by staff", actorId: null });
  await prisma.paystackTransaction.update({ where: { reference }, data: { status: "CREDITED", detail: "Assigned by staff", source: "STAFF" } });
  if (!payment.duplicate) await runBilling(organizationId, { trigger: "PAYMENT", customerId });
}

/** Reconciliation (billing-worker, every 15 min): successful payments of the last 2 days not yet credited. */
export async function reconcilePaystack(now = new Date()) {
  const orgs = await prisma.organization.findMany({ where: moduleWhere("subscribers"), select: { id: true } }); // few organizations; those without a key are skipped below
  const results: Array<{ organizationId: string; seen: number; credited: number; unmatched: number; error?: string }> = [];
  for (const { id } of orgs) {
    const { secretKey } = await loadPaystack(id);
    if (!secretKey) continue;
    try {
      const txns = await successfulSince(secretKey, new Date(now.getTime() - 2 * 86_400_000));
      let credited = 0; let unmatched = 0;
      for (const t of txns) {
        const done = await prisma.paystackTransaction.findUnique({ where: { reference: t.reference }, select: { status: true, organizationId: true } });
        if (done && (done.status === "CREDITED" || done.status === "UNMATCHED" || done.organizationId !== id)) continue;
        const r = await creditPaystack(id, t.reference, "RECONCILE", t);
        if (r.status === "CREDITED") credited += 1; else if (r.status === "UNMATCHED") unmatched += 1;
      }
      results.push({ organizationId: id, seen: txns.length, credited, unmatched });
    } catch (error) {
      results.push({ organizationId: id, seen: 0, credited: 0, unmatched: 0, error: error instanceof Error ? error.message : "failed" });
    }
  }
  return results;
}
