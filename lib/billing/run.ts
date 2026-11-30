import type { Prisma, SubscriptionStatus } from "@prisma/client";
import { breakerTrips, planCustomer, readBillingSettings, remindersFor, type CycleSub, type Step } from "@/lib/billing/cycle";
import { actionsFor, enqueue, runForSubscription } from "@/lib/billing/enforce";
import { balances, lockCustomer, naira } from "@/lib/billing/ledger";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * One billing run (docs/p9-billing.md §4, §6): plan every customer's services
 * (lib/billing/cycle.ts), then — in LIVE mode — carry it out one customer at a
 * time under a row lock, re-planning inside the lock so a payment arriving
 * meanwhile is never missed or double-counted. DRY_RUN records the report and
 * changes nothing. The circuit breaker blocks the suspensions of a run that
 * would suspend too many; renewals and reactivations still happen.
 */

type Trigger = "SCHEDULE" | "MANUAL" | "PAYMENT";
const SUB_SELECT = { id: true, customerId: true, accessType: true, staticIp: true, planId: true, pendingPlanId: true, status: true, paidUntil: true, graceDays: true, neverSuspend: true,
  termMonths: true, discountPercent: true, discountUntil: true,
  pendingPlan: { select: { name: true, priceKobo: true, vatPercent: true, vatInclusive: true } },
  plan: { select: { name: true, priceKobo: true, vatPercent: true, vatInclusive: true } }, customer: { select: { accountRef: true, name: true } } } as const;
type Row = Prisma.SubscriptionGetPayload<{ select: typeof SUB_SELECT }>;
const cycleSub = (r: Row): CycleSub => ({ id: r.id, status: r.status, paidUntil: r.paidUntil, graceDays: r.graceDays, neverSuspend: r.neverSuspend, plan: r.plan, nextPlan: r.pendingPlanId ? r.pendingPlan : null,
  termMonths: r.termMonths, discountPercent: r.discountPercent, discountUntil: r.discountUntil });

export type RunItem = { subscriptionId: string; customer: string; plan: string; step: Step["kind"] | "REMIND"; detail: string; applied: boolean };

function describe(step: Step) {
  if (step.kind === "RENEW") return `${naira(step.amountKobo)} · ${step.from.toISOString().slice(0, 10)} → ${step.to.toISOString().slice(0, 10)}${step.months ? ` (${step.months} months)` : ""}${step.discountNote ? ` · ${step.discountNote}` : ""}`;
  return step.reason;
}

export async function runBilling(organizationId: string, options: { trigger: Trigger; customerId?: string; now?: Date; actorId?: string | null }) {
  const now = options.now ?? new Date();
  const timeZone = rollupTimeZone();
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const settings = readBillingSettings(org.settings);
  const live = settings.mode === "LIVE";

  const rows = await prisma.subscription.findMany({ where: { organizationId, status: { not: "TERMINATED" }, ...(options.customerId ? { customerId: options.customerId } : {}) }, select: SUB_SELECT });
  const byCustomer = new Map<string, Row[]>();
  for (const r of rows) byCustomer.set(r.customerId, [...(byCustomer.get(r.customerId) ?? []), r]);
  const wallet = await balances([...byCustomer.keys()]);

  const planned = new Map<string, ReturnType<typeof planCustomer>>();
  for (const [customerId, subs] of byCustomer) planned.set(customerId, planCustomer(subs.map(cycleSub), wallet.get(customerId) ?? 0, now, settings, timeZone));
  const suspensions = [...planned.values()].reduce((n, p) => n + p.steps.filter((s) => s.kind === "SUSPEND").length, 0);
  const liveServices = await prisma.subscription.count({ where: { organizationId, status: { in: ["ACTIVE", "GRACE"] } } });
  const tripped = options.trigger !== "PAYMENT" && breakerTrips(suspensions, liveServices, settings);

  const run = await prisma.billingRun.create({ data: { organizationId, mode: settings.mode, trigger: options.trigger, tripped } });
  const items: RunItem[] = [];
  const counts: Record<string, number> = { RENEW: 0, ACTIVATE: 0, GRACE: 0, SUSPEND: 0, WAIT: 0, REMIND: 0, BLOCKED: 0 };
  const changed = new Set<string>();

  for (const [customerId, subs] of byCustomer) {
    const label = (id: string) => { const r = subs.find((s) => s.id === id)!; return { customer: `${r.customer.accountRef} · ${r.customer.name}`, plan: r.plan.name }; };
    if (!live) {
      const p = planned.get(customerId)!;
      for (const step of p.steps) { counts[step.kind] += 1; items.push({ subscriptionId: step.subscriptionId, ...label(step.subscriptionId), step: step.kind, detail: describe(step), applied: false }); }
      for (const s of subs) for (const kind of remindersFor(cycleSub(s), p.balanceAfter, now, settings)) { counts.REMIND += 1; items.push({ subscriptionId: s.id, ...label(s.id), step: "REMIND", detail: kind, applied: false }); }
      continue;
    }
    const first = planned.get(customerId)!;
    if (!first.steps.length && !subs.some((s) => remindersFor(cycleSub(s), first.balanceAfter, now, settings).length)) continue; // nothing to do
    await prisma.$transaction(async (tx) => {
      await lockCustomer(tx, customerId);
      const fresh = await tx.subscription.findMany({ where: { customerId, organizationId, status: { not: "TERMINATED" } }, select: SUB_SELECT });
      const balance = (await balances([customerId], tx)).get(customerId) ?? 0;
      const p = planCustomer(fresh.map(cycleSub), balance, now, settings, timeZone);
      const state = new Map(fresh.map((s) => [s.id, { ...s }]));
      for (const step of p.steps) {
        const sub = state.get(step.subscriptionId)!;
        if (step.kind === "SUSPEND" && tripped) { counts.BLOCKED += 1; items.push({ subscriptionId: sub.id, ...label(sub.id), step: "SUSPEND", detail: `Not suspended: circuit breaker (${suspensions} suspensions in one run)`, applied: false }); continue; }
        counts[step.kind] += 1;
        items.push({ subscriptionId: sub.id, ...label(sub.id), step: step.kind, detail: describe(step), applied: step.kind !== "WAIT" });
        if (step.kind === "WAIT") continue;
        const before = { accessType: sub.accessType, status: sub.status, planId: sub.planId, staticIp: sub.staticIp };
        const to: SubscriptionStatus = step.kind === "GRACE" ? "GRACE" : step.kind === "SUSPEND" ? "SUSPENDED" : "ACTIVE";
        const data: Prisma.SubscriptionUpdateInput = { status: to, ...(to !== sub.status ? { statusChangedAt: now } : {}) };
        if (step.kind === "RENEW") {
          data.paidUntil = step.to;
          if (step.switchPlan && sub.pendingPlanId) { data.plan = { connect: { id: sub.pendingPlanId } }; data.pendingPlan = { disconnect: true }; }
          await tx.ledgerEntry.create({ data: { organizationId, customerId, subscriptionId: sub.id, kind: "RENEWAL", amountKobo: -step.amountKobo, periodFrom: step.from, periodTo: step.to, vatPercent: step.vatPercent ?? null,
            description: `${step.planName}${step.months ? ` × ${step.months} months` : ""}: ${step.from.toISOString().slice(0, 10)} to ${step.to.toISOString().slice(0, 10)}${step.discountNote ? ` (${step.discountNote})` : ""}` } });
          await tx.subscriptionEvent.create({ data: { organizationId, subscriptionId: sub.id, kind: "RENEWED", reason: describe(step) } });
          await notice(tx, organizationId, customerId, sub.id, "RENEWED", step.to.toISOString());
          sub.paidUntil = step.to;
        }
        await tx.subscription.update({ where: { id: sub.id }, data });
        if (to !== sub.status) {
          await tx.subscriptionEvent.create({ data: { organizationId, subscriptionId: sub.id, kind: "STATUS", fromStatus: sub.status, toStatus: to, reason: step.kind === "RENEW" ? "Renewed from the wallet" : describe(step) } });
          const key = (sub.paidUntil ?? now).toISOString();
          if (to === "GRACE") await notice(tx, organizationId, customerId, sub.id, "GRACE", key);
          if (to === "SUSPENDED") await notice(tx, organizationId, customerId, sub.id, "SUSPENDED", key);
          if (to === "ACTIVE" && (sub.status === "SUSPENDED" || sub.status === "GRACE")) await notice(tx, organizationId, customerId, sub.id, "RESTORED", key);
          await enqueue(tx, organizationId, sub.id, actionsFor(before, { ...before, status: to, planId: step.kind === "RENEW" && step.switchPlan && sub.pendingPlanId ? sub.pendingPlanId : before.planId }), `Billing: ${describe(step)}`);
          sub.status = to; changed.add(sub.id);
        } else if (step.kind === "RENEW" && step.switchPlan && sub.pendingPlanId) {
          // Still live: the downgrade reaches the router in place (CoA).
          await enqueue(tx, organizationId, sub.id, actionsFor(before, { ...before, planId: sub.pendingPlanId }), `Plan changed to ${step.planName} at renewal`);
          changed.add(sub.id);
        }
        if (step.kind === "RENEW" && step.switchPlan && sub.pendingPlanId) { sub.planId = sub.pendingPlanId; sub.pendingPlanId = null; }
      }
      for (const s of state.values()) {
        for (const kind of remindersFor(cycleSub(s), p.balanceAfter, now, settings)) {
          if (await notice(tx, organizationId, customerId, s.id, kind, s.paidUntil!.toISOString())) { counts.REMIND += 1; items.push({ subscriptionId: s.id, ...label(s.id), step: "REMIND", detail: kind, applied: true }); }
        }
      }
    }, { timeout: 30_000 });
  }

  // Reconnect at once after a payment; the worker handles scheduled runs' router actions.
  if (live && options.trigger === "PAYMENT") for (const id of changed) await runForSubscription(id);
  const summary = { ...counts, customers: byCustomer.size, services: rows.length, suspensionsPlanned: suspensions, liveServices };
  if (options.trigger === "SCHEDULE" && !items.length) {
    // Nothing to do: do not keep an empty report every few minutes.
    await prisma.billingRun.delete({ where: { id: run.id } });
    return { id: null, mode: settings.mode, tripped, summary, items };
  }
  await prisma.billingRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), summary, items: items.slice(0, 1000) as unknown as Prisma.InputJsonValue } });
  if (tripped) {
    await prisma.auditEvent.create({ data: { organizationId, actorId: null, action: "BILLING_BREAKER_TRIPPED", entityType: "BillingRun", entityId: run.id,
      details: { label: `Billing run stopped ${suspensions} suspensions (more than ${settings.breakerPercent} % of ${liveServices} live services). Check payments, then run again.` } } });
  }
  return { id: run.id, mode: settings.mode, tripped, summary, items };
}

/** Queue a customer message once per (service, kind, paid-up date). Returns whether it is new. */
async function notice(tx: Prisma.TransactionClient, organizationId: string, customerId: string, subscriptionId: string, kind: string, dueKey: string) {
  const created = await tx.billingNotice.createMany({ data: [{ organizationId, customerId, subscriptionId, kind, dueKey }], skipDuplicates: true });
  return created.count > 0;
}

/** Scheduled runs for every organization with services; skipped while one is still running. */
export async function runAllDue(now = new Date()) {
  const orgs = await prisma.subscription.findMany({ where: { status: { not: "TERMINATED" }, organization: moduleWhere("subscribers") }, select: { organizationId: true }, distinct: ["organizationId"] });
  const results = [];
  for (const { organizationId } of orgs) {
    const running = await prisma.billingRun.findFirst({ where: { organizationId, finishedAt: null, startedAt: { gt: new Date(now.getTime() - 10 * 60_000) } } });
    if (running) continue;
    // Dry runs are reports: once an hour is enough.
    const settings = readBillingSettings((await prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } }))?.settings);
    if (settings.mode === "DRY_RUN" && await prisma.billingRun.findFirst({ where: { organizationId, trigger: "SCHEDULE", startedAt: { gt: new Date(now.getTime() - 60 * 60_000) } } })) continue;
    results.push(await runBilling(organizationId, { trigger: "SCHEDULE", now }));
  }
  return results;
}
