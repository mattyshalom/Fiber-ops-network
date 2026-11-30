import type { Prisma } from "@prisma/client";
import { addMonths, chargeFor, personalDiscount, readBillingSettings, termDiscount } from "@/lib/billing/cycle";
import { actionsFor, enqueue, runForSubscription } from "@/lib/billing/enforce";
import { balances, lockCustomer, naira } from "@/lib/billing/ledger";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * Changing plan (docs/p9-billing.md §18).
 * - Upgrade on a live, paid-up service: now; the wallet pays the price
 *   difference for the days left in the current month (pro rata); the router
 *   gets the new speed at once (CoA).
 * - Downgrade: from the next renewal (no refunds; the days paid for keep the
 *   faster plan). Choosing the current plan again cancels a pending downgrade.
 * - A service that is not live (suspended, not active yet): changes now, free;
 *   the next renewal charges the new price.
 */

type PlanLike = { id: string; name: string; priceKobo: number; vatPercent: number; vatInclusive: boolean };
type SubLike = { status: string; paidUntil: Date | null; plan: PlanLike; pendingPlanId: string | null };
export type Quote =
  | { kind: "UPGRADE_NOW"; chargeKobo: number; daysLeft: number }
  | { kind: "AT_RENEWAL"; effective: Date }
  | { kind: "NOW_FREE" }
  | { kind: "CANCEL_PENDING" };

/**
 * The period being paid for now (T9): how many months it covers and the share of the full price
 * that was charged for it (term and personal discounts), so an upgrade in a 3- or 12-month period
 * costs the difference for the time left at the same discounts. Monthly, no discount: { 1, 1 }.
 */
export type CurrentPeriod = { months: number; factor: number };

/** What changing to `plan` would do (pure). */
export function quote(sub: SubLike, plan: PlanLike, now: Date, timeZone: string, period: CurrentPeriod = { months: 1, factor: 1 }): Quote {
  if (plan.id === sub.plan.id) {
    if (sub.pendingPlanId) return { kind: "CANCEL_PENDING" };
    throw new PlanChangeError("You are already on this plan.", 400);
  }
  const live = (sub.status === "ACTIVE" || sub.status === "GRACE") && sub.paidUntil && sub.paidUntil > now;
  if (!live) return { kind: "NOW_FREE" };
  const monthly = chargeFor(plan) - chargeFor(sub.plan);
  if (monthly <= 0) return { kind: "AT_RENEWAL", effective: sub.paidUntil! };
  const diff = monthly * period.months * period.factor;
  const start = addMonths(sub.paidUntil!, -period.months, timeZone);
  const fraction = Math.min(1, Math.max(0, (sub.paidUntil!.getTime() - now.getTime()) / (sub.paidUntil!.getTime() - start.getTime())));
  return { kind: "UPGRADE_NOW", chargeKobo: Math.round(diff * fraction), daysLeft: Math.ceil((sub.paidUntil!.getTime() - now.getTime()) / 86_400_000) };
}

/** The current period from the renewal that ends at paidUntil (T9); monthly when there is none. */
export async function currentPeriod(db: Prisma.TransactionClient, organizationId: string, sub: { id: string; paidUntil: Date | null; termMonths?: number; discountPercent?: number; discountUntil?: Date | null }, timeZone: string): Promise<CurrentPeriod> {
  if (!sub.paidUntil) return { months: 1, factor: 1 };
  const last = await db.ledgerEntry.findFirst({ where: { subscriptionId: sub.id, kind: "RENEWAL", periodTo: sub.paidUntil, NOT: { description: { startsWith: "Upgrade" } } }, orderBy: { id: "desc" }, select: { periodFrom: true } });
  const months = last?.periodFrom ? ([12, 3].find((m) => addMonths(last.periodFrom!, m, timeZone).getTime() === sub.paidUntil!.getTime()) ?? 1) : 1;
  if (months === 1 && !sub.discountPercent) return { months: 1, factor: 1 };
  const settings = readBillingSettings((await db.organization.findUnique({ where: { id: organizationId }, select: { settings: true } }))?.settings);
  const start = addMonths(sub.paidUntil, -months, timeZone);
  return { months, factor: (1 - termDiscount(months, settings) / 100) * (1 - personalDiscount(sub, start) / 100) };
}

export class PlanChangeError extends Error { constructor(message: string, readonly status: number, readonly shortKobo?: number) { super(message); } }

export async function changePlan(organizationId: string, subscriptionId: string, planId: string, actor: { id: string | null; label: string }, now = new Date()) {
  const timeZone = rollupTimeZone();
  const outcome = await prisma.$transaction(async (tx) => {
    const sub = await tx.subscription.findFirst({ where: { id: subscriptionId, organizationId, status: { not: "TERMINATED" } }, include: { plan: true } });
    if (!sub) throw new PlanChangeError("Service not found.", 404);
    await lockCustomer(tx, sub.customerId);
    const plan = await tx.billingPlan.findFirst({ where: { id: planId, organizationId, active: true } });
    if (!plan) throw new PlanChangeError("Choose one of the plans on offer.", 404);
    const q = quote(sub, plan, now, timeZone, await currentPeriod(tx, organizationId, sub, timeZone));
    const before = { accessType: sub.accessType, status: sub.status, planId: sub.planId, staticIp: sub.staticIp };
    const event = (reason: string) => tx.subscriptionEvent.create({ data: { organizationId, subscriptionId, kind: "PLAN", actorId: actor.id, reason: `${reason} (${actor.label})` } });
    if (q.kind === "CANCEL_PENDING") {
      await tx.subscription.update({ where: { id: subscriptionId }, data: { pendingPlanId: null } });
      await event(`Pending change cancelled; stays on ${sub.plan.name}`);
    } else if (q.kind === "AT_RENEWAL") {
      await tx.subscription.update({ where: { id: subscriptionId }, data: { pendingPlanId: plan.id } });
      await event(`${sub.plan.name} → ${plan.name} from the next renewal (${q.effective.toISOString().slice(0, 10)})`);
    } else {
      if (q.kind === "UPGRADE_NOW") {
        const balance = (await balances([sub.customerId], tx)).get(sub.customerId) ?? 0;
        if (balance < q.chargeKobo) throw new PlanChangeError(`The upgrade costs ${naira(q.chargeKobo)} for the ${q.daysLeft} days left; your wallet has ${naira(balance)}. Pay ${naira(q.chargeKobo - balance)} first.`, 402, q.chargeKobo - balance);
        await tx.ledgerEntry.create({ data: { organizationId, customerId: sub.customerId, subscriptionId, kind: "RENEWAL", amountKobo: -q.chargeKobo, actorId: actor.id,
          description: `Upgrade ${sub.plan.name} → ${plan.name} for the ${q.daysLeft} days left (pro rata)`, periodFrom: now, periodTo: sub.paidUntil } });
      }
      await tx.subscription.update({ where: { id: subscriptionId }, data: { planId: plan.id, pendingPlanId: null } });
      await event(`${sub.plan.name} → ${plan.name} now${q.kind === "UPGRADE_NOW" ? ` (${naira(q.chargeKobo)} for ${q.daysLeft} days)` : ""}`);
      await enqueue(tx, organizationId, subscriptionId, actionsFor(before, { ...before, planId: plan.id }), `Plan changed to ${plan.name}`);
    }
    await tx.auditEvent.create({ data: { organizationId, actorId: actor.id, action: "SUBSCRIPTION_CHANGED", entityType: "Subscription", entityId: subscriptionId, details: { label: `Plan: ${sub.plan.name} → ${plan.name} (${q.kind.toLowerCase().replace(/_/g, " ")}, ${actor.label})` } } });
    return { quote: q, plan: plan.name };
  });
  const router = outcome.quote.kind === "UPGRADE_NOW" || outcome.quote.kind === "NOW_FREE" ? await runForSubscription(subscriptionId) : [];
  return { ...outcome, router };
}
