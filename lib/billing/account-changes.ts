import { z } from "zod";
import { TERMS, readBillingSettings, renewalCharge } from "@/lib/billing/cycle";
import { lockCustomer, naira } from "@/lib/billing/ledger";
import { normalizePhone } from "@/lib/billing/whatsapp";
import { prisma } from "@/lib/prisma";

/**
 * Billing terms, discounts, one-off charges and contact changes (docs/p13-operations-platform-plan.md T9).
 *   term       1, 3 or 12 months per renewal; from the next renewal; the customer or staff.
 *   discount   a personal % on renewals, optionally until a date, with a reason; administrators.
 *   charge     a one-off debit (equipment sale, other): an invoice; Accounts and administrators.
 *   phone      a customer's new phone (their sign-in): asked in the portal, applied by staff.
 */

export class AccountChangeError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
type Actor = { id: string | null; label: string };

export const termSchema = z.object({ termMonths: z.union([z.literal(1), z.literal(3), z.literal(12)]) });

/** What each term would cost for this service now (for the portal and staff screens). */
export async function termOptions(organizationId: string, sub: { termMonths: number; discountPercent: number; discountUntil: Date | null; paidUntil: Date | null; plan: { priceKobo: number; vatPercent: number; vatInclusive: boolean } }) {
  const settings = readBillingSettings((await prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } }))?.settings);
  const at = sub.paidUntil && sub.paidUntil > new Date() ? sub.paidUntil : new Date();
  return TERMS.map((months) => {
    const c = renewalCharge(sub.plan, { ...sub, termMonths: months }, settings, at);
    return { months, amountKobo: c.amountKobo, fullKobo: c.fullKobo, termDiscount: c.termDiscount, perMonthKobo: Math.round(c.amountKobo / months), current: sub.termMonths === months };
  });
}

export async function setTerm(organizationId: string, subscriptionId: string, months: number, actor: Actor, customerId?: string) {
  if (!(TERMS as readonly number[]).includes(months)) throw new AccountChangeError("Choose 1, 3 or 12 months.");
  const sub = await prisma.subscription.findFirst({ where: { id: subscriptionId, organizationId, status: { not: "TERMINATED" }, ...(customerId ? { customerId } : {}) }, select: { id: true, termMonths: true, customerId: true, customer: { select: { accountRef: true } } } });
  if (!sub) throw new AccountChangeError("Service not found.", 404);
  if (sub.termMonths === months) return { changed: false };
  await prisma.$transaction([
    prisma.subscription.update({ where: { id: sub.id }, data: { termMonths: months } }),
    prisma.subscriptionEvent.create({ data: { organizationId, subscriptionId: sub.id, kind: "PLAN", actorId: actor.id, reason: `Billing term ${sub.termMonths} → ${months} month${months === 1 ? "" : "s"} from the next renewal (${actor.label})` } }),
    prisma.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "BILLING_TERM_CHANGED", entityType: "Subscription", entityId: sub.id, details: { label: `${sub.customer.accountRef}: pays every ${months} month${months === 1 ? "" : "s"} from the next renewal (${actor.label})`, from: sub.termMonths, to: months } } }),
  ]);
  return { changed: true };
}

export const discountSchema = z.object({
  percent: z.number().min(0).max(100),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  reason: z.string().trim().max(200).optional().nullable(),
}).refine((d) => d.percent === 0 || (d.reason && d.reason.length >= 3), { message: "Say why the discount is given." });

export async function setDiscount(organizationId: string, subscriptionId: string, input: z.infer<typeof discountSchema>, actor: Actor) {
  const sub = await prisma.subscription.findFirst({ where: { id: subscriptionId, organizationId }, select: { id: true, discountPercent: true, discountUntil: true, customer: { select: { accountRef: true } } } });
  if (!sub) throw new AccountChangeError("Service not found.", 404);
  const until = input.until ? new Date(`${input.until}T23:59:59Z`) : null;
  await prisma.$transaction([
    prisma.subscription.update({ where: { id: sub.id }, data: { discountPercent: input.percent, discountUntil: input.percent ? until : null, discountReason: input.percent ? input.reason ?? null : null } }),
    prisma.subscriptionEvent.create({ data: { organizationId, subscriptionId: sub.id, kind: "PLAN", actorId: actor.id, reason: input.percent ? `Discount ${input.percent} %${until ? ` until ${input.until}` : ""}: ${input.reason} (${actor.label})` : `Discount removed (${actor.label})` } }),
    prisma.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "BILLING_DISCOUNT_SET", entityType: "Subscription", entityId: sub.id,
      details: { label: `${sub.customer.accountRef}: discount ${sub.discountPercent} % → ${input.percent} %${until ? ` until ${input.until}` : ""}${input.reason ? ` (${input.reason})` : ""}` } } }),
  ]);
}

export const CHARGE_CATEGORIES = { EQUIPMENT: "Equipment", INSTALLATION: "Installation or relocation work", OTHER: "Other" } as const;
export const chargeSchema = z.object({
  category: z.enum(["EQUIPMENT", "INSTALLATION", "OTHER"]),
  description: z.string().trim().min(3, "Say what it is for, e.g. ONU HG8546M.").max(160),
  serial: z.string().trim().max(60).optional().nullable(),
  amountKobo: z.number().int().min(100, "At least ₦1.").max(100_000_000),
  /** VAT included in the amount, for the invoice's breakdown. */
  vatPercent: z.number().min(0).max(50).nullable().optional(),
  subscriptionId: z.string().uuid().nullable().optional(),
});

/** A one-off charge to the customer's wallet (an invoice). Never suspends by itself; renewals see the lower balance. */
export async function addCharge(organizationId: string, customerId: string, input: z.infer<typeof chargeSchema>, actor: Actor) {
  const customer = await prisma.customer.findFirst({ where: { id: customerId, organizationId }, select: { id: true, accountRef: true } });
  if (!customer) throw new AccountChangeError("Customer not found.", 404);
  if (input.subscriptionId && !await prisma.subscription.findFirst({ where: { id: input.subscriptionId, customerId } })) throw new AccountChangeError("Service not found.", 404);
  const description = `${CHARGE_CATEGORIES[input.category]}: ${input.description}${input.serial ? ` (serial ${input.serial})` : ""}`;
  return prisma.$transaction(async (tx) => {
    await lockCustomer(tx, customerId);
    const entry = await tx.ledgerEntry.create({ data: { organizationId, customerId, subscriptionId: input.subscriptionId ?? null, kind: "FEE", amountKobo: -input.amountKobo, description, vatPercent: input.vatPercent ?? null, actorId: actor.id } });
    await tx.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "BILLING_CHARGE_ADDED", entityType: "Customer", entityId: customerId, details: { label: `${customer.accountRef}: ${description} ${naira(input.amountKobo)} (${actor.label})` } } });
    return entry;
  });
}

/** Apply the new phone a customer asked for (PHONE_CHANGE request); the request is resolved. */
export async function applyPhoneChange(organizationId: string, ticketId: bigint, actor: { id: string; label: string }) {
  const t = await prisma.supportTicket.findFirst({ where: { id: ticketId, organizationId, category: "PHONE_CHANGE" }, include: { customer: { select: { id: true, accountRef: true, phone: true } } } });
  if (!t) throw new AccountChangeError("Request not found.", 404);
  if (t.appliedAt) throw new AccountChangeError("This change was already applied.", 409);
  const phone = (t.meta as { phone?: string } | null)?.phone;
  if (!phone || !normalizePhone(phone)) throw new AccountChangeError("The request has no valid phone number.");
  await prisma.$transaction([
    prisma.customer.update({ where: { id: t.customer.id }, data: { phone } }),
    prisma.supportTicket.update({ where: { id: t.id }, data: { appliedAt: new Date(), status: "RESOLVED", staffLastAt: new Date() } }),
    prisma.supportMessage.create({ data: { organizationId, ticketId: t.id, author: "STAFF", staffId: actor.id, body: `Your phone number has been changed to ${phone}. Sign-in codes will go to it from now on.` } }),
    prisma.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "CUSTOMER_PHONE_CHANGED", entityType: "Customer", entityId: t.customer.id, details: { label: `${t.customer.accountRef}: phone changed at the customer's request #${t.id} (${actor.label})` } } }),
  ]);
  return { phone };
}
