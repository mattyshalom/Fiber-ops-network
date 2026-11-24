import { chargeFor, localMonth, localYearMonth, readBillingSettings } from "@/lib/billing/cycle";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * Monthly revenue and collections report (docs/p9-billing.md §22), for
 * administrators: what was billed (renewals) against what came in (payments),
 * subscribers gained and lost, revenue by plan and by router, a 6-month trend,
 * and who has been suspended longest with what they owe. Months follow the
 * organization's time zone. Money in kobo.
 */

export type MonthlyReport = {
  month: string;
  live: boolean;
  billed: { kobo: number; count: number };
  received: { kobo: number; count: number; byMethod: Array<{ method: string; kobo: number; count: number }> };
  /** Installation and other one-off fees charged (docs/p10-requests.md §6). */
  fees: { kobo: number; count: number };
  adjustmentsKobo: number;
  /** Received ÷ billed (null when nothing was billed). */
  collectionRate: number | null;
  /** Billed ÷ services renewed in the month. */
  arpuKobo: number | null;
  subscribers: { added: number; terminated: number; suspended: number; reconnected: number; live: number; grace: number; suspendedNow: number };
  byPlan: Array<{ plan: string; renewals: number; kobo: number; liveNow: number }>;
  byRouter: Array<{ router: string; renewals: number; kobo: number }>;
  trend: Array<{ month: string; billedKobo: number; receivedKobo: number }>;
  owed: { customers: number; kobo: number };
  longestSuspended: Array<{ account: string; customer: string; plan: string; since: string; days: number; owedKobo: number }>;
};

export function parseMonth(value: string | null | undefined, now = new Date(), timeZone = rollupTimeZone()) {
  const m = value?.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (m) return { year: Number(m[1]), month: Number(m[2]) };
  return localYearMonth(now, timeZone);
}

const n = (v: unknown) => Number(v ?? 0);

export async function monthlyReport(organizationId: string, year: number, month: number, now = new Date()): Promise<MonthlyReport> {
  const tz = rollupTimeZone();
  const cur = localMonth(year, month, tz);
  const next = localMonth(year, month + 1, tz);
  const first = localMonth(year, month - 5, tz);
  const inMonth = { gte: cur.start, lt: next.start };
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });

  const [byKind, byMethod, renewedSubs, added, events, statusNow, byPlan, livePerPlan, byRouter, trend, suspended, balances] = await Promise.all([
    prisma.ledgerEntry.groupBy({ by: ["kind"], where: { organizationId, createdAt: inMonth }, _sum: { amountKobo: true }, _count: true }),
    prisma.ledgerEntry.groupBy({ by: ["method"], where: { organizationId, kind: "PAYMENT", createdAt: inMonth }, _sum: { amountKobo: true }, _count: true }),
    prisma.ledgerEntry.findMany({ where: { organizationId, kind: "RENEWAL", createdAt: inMonth, subscriptionId: { not: null } }, distinct: ["subscriptionId"], select: { subscriptionId: true } }),
    prisma.subscription.count({ where: { organizationId, createdAt: inMonth } }),
    prisma.subscriptionEvent.findMany({ where: { organizationId, kind: "STATUS", at: inMonth }, select: { fromStatus: true, toStatus: true } }),
    prisma.subscription.groupBy({ by: ["status"], where: { organizationId }, _count: true }),
    prisma.$queryRaw<Array<{ plan: string; renewals: bigint; kobo: bigint }>>`
      SELECT p.name AS plan, count(*)::bigint AS renewals, (-sum(l."amountKobo"))::bigint AS kobo
      FROM "LedgerEntry" l JOIN "Subscription" s ON s.id = l."subscriptionId" JOIN "BillingPlan" p ON p.id = s."planId"
      WHERE l."organizationId" = ${organizationId}::uuid AND l.kind = 'RENEWAL' AND l."createdAt" >= ${cur.start} AND l."createdAt" < ${next.start}
      GROUP BY p.name ORDER BY kobo DESC`,
    prisma.$queryRaw<Array<{ plan: string; live: bigint }>>`
      SELECT p.name AS plan, count(*)::bigint AS live FROM "Subscription" s JOIN "BillingPlan" p ON p.id = s."planId"
      WHERE s."organizationId" = ${organizationId}::uuid AND s.status IN ('ACTIVE', 'GRACE') GROUP BY p.name`,
    prisma.$queryRaw<Array<{ router: string | null; renewals: bigint; kobo: bigint }>>`
      SELECT n.name AS router, count(*)::bigint AS renewals, (-sum(l."amountKobo"))::bigint AS kobo
      FROM "LedgerEntry" l JOIN "Subscription" s ON s.id = l."subscriptionId" LEFT JOIN "RadiusNas" n ON n.id = s."nasId"
      WHERE l."organizationId" = ${organizationId}::uuid AND l.kind = 'RENEWAL' AND l."createdAt" >= ${cur.start} AND l."createdAt" < ${next.start}
      GROUP BY n.name ORDER BY kobo DESC`,
    prisma.$queryRaw<Array<{ month: string; billed: bigint; received: bigint }>>`
      SELECT to_char((l."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM') AS month,
        (-sum(l."amountKobo") FILTER (WHERE l.kind = 'RENEWAL'))::bigint AS billed,
        (sum(l."amountKobo") FILTER (WHERE l.kind = 'PAYMENT'))::bigint AS received
      FROM "LedgerEntry" l
      WHERE l."organizationId" = ${organizationId}::uuid AND l."createdAt" >= ${first.start} AND l."createdAt" < ${next.start}
      GROUP BY 1`,
    prisma.subscription.findMany({ where: { organizationId, status: "SUSPENDED" }, orderBy: { statusChangedAt: "asc" },
      select: { statusChangedAt: true, customerId: true, plan: { select: { name: true, priceKobo: true, vatPercent: true, vatInclusive: true } }, customer: { select: { accountRef: true, name: true } } } }),
    prisma.ledgerEntry.groupBy({ by: ["customerId"], where: { organizationId }, _sum: { amountKobo: true } }),
  ]);

  const kind = (k: string) => byKind.find((r) => r.kind === k);
  const billed = Math.abs(n(kind("RENEWAL")?._sum.amountKobo));
  const received = n(kind("PAYMENT")?._sum.amountKobo);
  const status = Object.fromEntries(statusNow.map((s) => [s.status, s._count]));
  const balance = new Map(balances.map((b) => [b.customerId, n(b._sum.amountKobo)]));

  // What each customer owes for services that are not live: their monthly charges minus their wallet.
  const owing = await prisma.subscription.findMany({ where: { organizationId, status: { in: ["GRACE", "SUSPENDED"] } }, select: { customerId: true, plan: { select: { priceKobo: true, vatPercent: true, vatInclusive: true } } } });
  const charges = new Map<string, number>();
  for (const s of owing) charges.set(s.customerId, (charges.get(s.customerId) ?? 0) + chargeFor(s.plan));
  const owedBy = new Map([...charges].map(([c, k]) => [c, Math.max(0, k - (balance.get(c) ?? 0))]));
  const owedList = [...owedBy.values()].filter((k) => k > 0);

  const trendMap = new Map(trend.map((t) => [t.month, t]));
  const months = Array.from({ length: 6 }, (_, i) => localMonth(year, month - 5 + i, tz).label);

  return {
    month: cur.label,
    live: readBillingSettings(org.settings).mode === "LIVE",
    billed: { kobo: billed, count: kind("RENEWAL")?._count ?? 0 },
    received: { kobo: received, count: kind("PAYMENT")?._count ?? 0, byMethod: byMethod.map((m) => ({ method: m.method ?? "OTHER", kobo: n(m._sum.amountKobo), count: m._count })).sort((a, b) => b.kobo - a.kobo) },
    fees: { kobo: Math.abs(n(kind("FEE")?._sum.amountKobo)), count: kind("FEE")?._count ?? 0 },
    adjustmentsKobo: n(kind("ADJUSTMENT")?._sum.amountKobo) + n(kind("REFUND")?._sum.amountKobo) + n(kind("OPENING")?._sum.amountKobo),
    collectionRate: billed ? received / billed : null,
    arpuKobo: renewedSubs.length ? Math.round(billed / renewedSubs.length) : null,
    subscribers: {
      added,
      terminated: events.filter((e) => e.toStatus === "TERMINATED").length,
      suspended: events.filter((e) => e.toStatus === "SUSPENDED").length,
      reconnected: events.filter((e) => e.fromStatus === "SUSPENDED" && (e.toStatus === "ACTIVE" || e.toStatus === "GRACE")).length,
      live: status.ACTIVE ?? 0, grace: status.GRACE ?? 0, suspendedNow: status.SUSPENDED ?? 0,
    },
    byPlan: byPlan.map((p) => ({ plan: p.plan, renewals: n(p.renewals), kobo: n(p.kobo), liveNow: n(livePerPlan.find((l) => l.plan === p.plan)?.live) })),
    byRouter: byRouter.map((r) => ({ router: r.router ?? "No router", renewals: n(r.renewals), kobo: n(r.kobo) })),
    trend: months.map((m) => ({ month: m, billedKobo: n(trendMap.get(m)?.billed), receivedKobo: n(trendMap.get(m)?.received) })),
    owed: { customers: owedList.length, kobo: owedList.reduce((a, b) => a + b, 0) },
    longestSuspended: suspended.slice(0, 20).map((s) => ({
      account: s.customer.accountRef, customer: s.customer.name, plan: s.plan.name, since: s.statusChangedAt.toISOString(),
      days: Math.floor((now.getTime() - s.statusChangedAt.getTime()) / 86_400_000), owedKobo: owedBy.get(s.customerId) ?? 0,
    })),
  };
}

const naira = (kobo: number) => (kobo / 100).toFixed(2);
const csvCell = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s; };

/** The report as CSV (sections one after another; amounts in naira). */
export function reportCsv(r: MonthlyReport) {
  const rows: Array<Array<string | number>> = [
    ["Revenue report", r.month, r.live ? "live" : "dry run"], [],
    ["Measure", "Value"],
    ["Billed (renewals), NGN", naira(r.billed.kobo)], ["Renewals", r.billed.count],
    ["Installation fees, NGN", naira(r.fees.kobo)], ["Fees charged", r.fees.count],
    ["Received (payments), NGN", naira(r.received.kobo)], ["Payments", r.received.count],
    ["Collection rate", r.collectionRate === null ? "" : `${(r.collectionRate * 100).toFixed(1)}%`],
    ["Average revenue per service, NGN", r.arpuKobo === null ? "" : naira(r.arpuKobo)],
    ["Adjustments and opening balances, NGN", naira(r.adjustmentsKobo)],
    ["New subscriptions", r.subscribers.added], ["Terminated", r.subscribers.terminated], ["Suspensions", r.subscribers.suspended], ["Reconnections", r.subscribers.reconnected],
    ["Owed by customers not live, NGN", naira(r.owed.kobo)], [],
    ["Payment method", "Payments", "NGN"], ...r.received.byMethod.map((m) => [m.method, m.count, naira(m.kobo)]), [],
    ["Plan", "Renewals", "NGN", "Live now"], ...r.byPlan.map((p) => [p.plan, p.renewals, naira(p.kobo), p.liveNow]), [],
    ["Router", "Renewals", "NGN"], ...r.byRouter.map((p) => [p.router, p.renewals, naira(p.kobo)]), [],
    ["Month", "Billed NGN", "Received NGN"], ...r.trend.map((t) => [t.month, naira(t.billedKobo), naira(t.receivedKobo)]), [],
    ["Suspended longest: account", "Customer", "Plan", "Since", "Days", "Owes NGN"], ...r.longestSuspended.map((s) => [s.account, s.customer, s.plan, s.since.slice(0, 10), s.days, naira(s.owedKobo)]),
  ];
  return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}
