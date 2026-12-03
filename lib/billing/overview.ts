import { localDay, localMonth, readBillingSettings, renewalCharge } from "@/lib/billing/cycle";
import { stockLevels } from "@/lib/inventory-stock";
import { hasModule } from "@/lib/modules";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * The accounts overview (2026-12-03): one month of the company's money at a glance, compared with
 * the month before, for Accounts and administrators. Everything is counted from FiberOps' own records
 * (customer wallets, Paystack, day closes, stock receipts, the network): it is not a full profit
 * and loss, since salaries, rent, bandwidth and other costs are kept in the accounting package.
 * Money in kobo; months and days in the organization's time zone.
 */

const n = (v: unknown) => Number(v ?? 0);

/** VAT inside a VAT-inclusive amount at a rate (7.5 % of ₦10,750 is ₦750). */
export const vatInside = (amountKobo: number, vatPercent: number | null) => (vatPercent ? Math.round((amountKobo * vatPercent) / (100 + vatPercent)) : 0);

/** Change from last month as a fraction (0.12 = 12 % up); null when last month was nothing. */
export const change = (now: number, before: number) => (before ? (now - before) / Math.abs(before) : null);

/**
 * Days that need a close: days of the month up to yesterday that had payments and were not closed,
 * and closed days whose payments changed after the close.
 */
export function closeProblems(paid: Array<{ day: string; kobo: number; count: number }>, closes: Array<{ day: string; totalKobo: number }>, today: string) {
  const closed = new Map(closes.map((c) => [c.day, c.totalKobo]));
  const notClosed: string[] = []; const changed: string[] = [];
  for (const p of paid) {
    if (p.day >= today) continue;
    if (!closed.has(p.day)) notClosed.push(p.day);
    else if (closed.get(p.day) !== p.kobo) changed.push(p.day);
  }
  return { notClosed: notClosed.sort(), changed: changed.sort() };
}

export async function accountsOverview(organizationId: string, year: number, month: number, now = new Date()) {
  const tz = rollupTimeZone();
  const cur = localMonth(year, month, tz); const next = localMonth(year, month + 1, tz); const prev = localMonth(year, month - 1, tz);
  const first = localMonth(year, month - 11, tz);
  const inCur = { gte: cur.start, lt: next.start }; const inPrev = { gte: prev.start, lt: cur.start };
  const today = localDay(now, tz).date;
  const weekAhead = new Date(now.getTime() + 7 * 86_400_000);
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const settings = readBillingSettings(org.settings);

  const [kindsCur, kindsPrev, methods, vatRows, trend, balances, liveSubs, statuses, events, newSubs, paidDays, closes, unmatched, paystackCur, manual, lastRun, dueSoon] = await Promise.all([
    prisma.ledgerEntry.groupBy({ by: ["kind"], where: { organizationId, createdAt: inCur }, _sum: { amountKobo: true }, _count: true }),
    prisma.ledgerEntry.groupBy({ by: ["kind"], where: { organizationId, createdAt: inPrev }, _sum: { amountKobo: true }, _count: true }),
    prisma.ledgerEntry.groupBy({ by: ["method"], where: { organizationId, kind: "PAYMENT", createdAt: inCur }, _sum: { amountKobo: true }, _count: true }),
    prisma.ledgerEntry.groupBy({ by: ["vatPercent"], where: { organizationId, kind: { in: ["RENEWAL", "FEE"] }, createdAt: inCur }, _sum: { amountKobo: true } }),
    prisma.$queryRaw<Array<{ month: string; billed: bigint | null; received: bigint | null }>>`
      SELECT to_char((l."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM') AS month,
        (-sum(l."amountKobo") FILTER (WHERE l.kind IN ('RENEWAL', 'FEE')))::bigint AS billed,
        (sum(l."amountKobo") FILTER (WHERE l.kind = 'PAYMENT'))::bigint AS received
      FROM "LedgerEntry" l
      WHERE l."organizationId" = ${organizationId}::uuid AND l."createdAt" >= ${first.start} AND l."createdAt" < ${next.start}
      GROUP BY 1`,
    // Wallets now: what customers owe in total, and the prepaid credit the company holds for them.
    prisma.$queryRaw<Array<{ owing: bigint | null; debtors: bigint; credit: bigint | null; holders: bigint }>>`
      SELECT sum(-b) FILTER (WHERE b < 0) AS owing, count(*) FILTER (WHERE b < 0) AS debtors,
             sum(b) FILTER (WHERE b > 0) AS credit, count(*) FILTER (WHERE b > 0) AS holders
      FROM (SELECT sum("amountKobo") AS b FROM "LedgerEntry" WHERE "organizationId" = ${organizationId}::uuid GROUP BY "customerId") w`,
    prisma.subscription.findMany({ where: { organizationId, status: { in: ["ACTIVE", "GRACE"] } },
      select: { status: true, termMonths: true, discountPercent: true, discountUntil: true, plan: { select: { priceKobo: true, vatPercent: true, vatInclusive: true } } } }),
    prisma.subscription.groupBy({ by: ["status"], where: { organizationId }, _count: true }),
    prisma.subscriptionEvent.findMany({ where: { organizationId, kind: "STATUS", at: inCur }, select: { fromStatus: true, toStatus: true } }),
    prisma.subscription.count({ where: { organizationId, createdAt: inCur } }),
    prisma.$queryRaw<Array<{ day: string; kobo: bigint; count: bigint }>>`
      SELECT to_char((l."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS day, sum(l."amountKobo")::bigint AS kobo, count(*)::bigint AS count
      FROM "LedgerEntry" l WHERE l."organizationId" = ${organizationId}::uuid AND l.kind = 'PAYMENT' AND l."createdAt" >= ${cur.start} AND l."createdAt" < ${next.start}
      GROUP BY 1`,
    prisma.billingDayClose.findMany({ where: { organizationId, day: { gte: `${cur.label}-01`, lte: `${cur.label}-31` } }, select: { day: true, totalKobo: true } }),
    prisma.paystackTransaction.count({ where: { organizationId, status: "UNMATCHED" } }),
    prisma.paystackTransaction.groupBy({ by: ["status"], where: { organizationId, createdAt: inCur }, _count: true, _sum: { amountKobo: true } }),
    prisma.ledgerEntry.findMany({ where: { organizationId, kind: { in: ["ADJUSTMENT", "REFUND", "OPENING"] }, createdAt: inCur }, orderBy: { createdAt: "desc" }, take: 15,
      select: { id: true, kind: true, amountKobo: true, description: true, createdAt: true, actorId: true, customer: { select: { accountRef: true, name: true } } } }),
    prisma.billingRun.findFirst({ where: { organizationId }, orderBy: { startedAt: "desc" }, select: { mode: true, trigger: true, startedAt: true, finishedAt: true, tripped: true } }),
    prisma.subscription.findMany({ where: { organizationId, status: "ACTIVE", paidUntil: { gte: now, lt: weekAhead } },
      select: { termMonths: true, discountPercent: true, discountUntil: true, paidUntil: true, plan: { select: { priceKobo: true, vatPercent: true, vatInclusive: true } } } }),
  ]);

  const sum = (rows: typeof kindsCur, ...kinds: string[]) => rows.filter((r) => kinds.includes(r.kind)).reduce((s, r) => s + n(r._sum.amountKobo), 0);
  const count = (rows: typeof kindsCur, kind: string) => rows.find((r) => r.kind === kind)?._count ?? 0;
  const money = (rows: typeof kindsCur) => ({
    receivedKobo: sum(rows, "PAYMENT"), payments: count(rows, "PAYMENT"),
    renewalsKobo: -sum(rows, "RENEWAL"), renewals: count(rows, "RENEWAL"),
    feesKobo: -sum(rows, "FEE"), fees: count(rows, "FEE"),
    refundsKobo: -sum(rows, "REFUND"), refunds: count(rows, "REFUND"),
    adjustmentsKobo: sum(rows, "ADJUSTMENT", "OPENING"),
  });
  const m = money(kindsCur); const p = money(kindsPrev);
  const billed = m.renewalsKobo + m.feesKobo; const billedPrev = p.renewalsKobo + p.feesKobo;
  const vatKobo = vatRows.reduce((s, r) => s + vatInside(-n(r._sum.amountKobo), r.vatPercent), 0);
  // Monthly recurring revenue: every live service's renewal charge spread over the months it pays for.
  const mrrKobo = Math.round(liveSubs.reduce((s, sub) => { const c = renewalCharge(sub.plan, sub, settings, now); return s + c.amountKobo / c.months; }, 0));
  const st = (s: string) => statuses.find((x) => x.status === s)?._count ?? 0;
  const live = st("ACTIVE") + st("GRACE");
  const terminated = events.filter((e) => e.toStatus === "TERMINATED").length;
  const trendMap = new Map(trend.map((t) => [t.month, t]));
  const due = dueSoon.reduce((s, sub) => s + renewalCharge(sub.plan, sub, settings, sub.paidUntil ?? now).amountKobo, 0);
  const actors = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(manual.flatMap((e) => (e.actorId ? [e.actorId] : [])))] } }, select: { id: true, displayName: true } })).map((u) => [u.id, u.displayName]));

  // Equipment bought into stock this month (receipts with a unit cost).
  const inventoryOn = await hasModule(organizationId, "inventory");
  const receipts = inventoryOn ? await prisma.inventoryMovement.findMany({ where: { organizationId, type: "RECEIPT", createdAt: inCur, unitCostKobo: { not: null } }, select: { quantity: true, unitCostKobo: true } }) : [];
  const purchasesKobo = Math.round(receipts.reduce((s, r) => s + Number(r.quantity) * (r.unitCostKobo ?? 0), 0));

  return {
    month: cur.label, previousMonth: prev.label, today, live: settings.mode === "LIVE",
    money: {
      ...m, billedKobo: billed, vatKobo, purchasesKobo,
      collectionRate: billed ? m.receivedKobo / billed : null,
      /** Cash in less refunds and stock bought: the movement FiberOps can see, not profit. */
      netCashKobo: m.receivedKobo - m.refundsKobo - purchasesKobo,
      previous: { receivedKobo: p.receivedKobo, billedKobo: billedPrev, collectionRate: billedPrev ? p.receivedKobo / billedPrev : null },
      change: { received: change(m.receivedKobo, p.receivedKobo), billed: change(billed, billedPrev) },
      byMethod: methods.map((r) => ({ method: r.method ?? "OTHER", kobo: n(r._sum.amountKobo), count: r._count })).sort((a, b) => b.kobo - a.kobo),
      mrrKobo, arpuKobo: live ? Math.round(mrrKobo / live) : null,
      owedKobo: n(balances[0]?.owing), debtors: n(balances[0]?.debtors),
      creditKobo: n(balances[0]?.credit), creditHolders: n(balances[0]?.holders),
    },
    trend: Array.from({ length: 12 }, (_, i) => localMonth(year, month - 11 + i, tz).label)
      .map((label) => ({ month: label, billedKobo: n(trendMap.get(label)?.billed), receivedKobo: n(trendMap.get(label)?.received) })),
    customers: {
      live, active: st("ACTIVE"), grace: st("GRACE"), suspended: st("SUSPENDED"), added: newSubs, terminated,
      suspendedThisMonth: events.filter((e) => e.toStatus === "SUSPENDED").length,
      reconnected: events.filter((e) => e.fromStatus === "SUSPENDED" && (e.toStatus === "ACTIVE" || e.toStatus === "GRACE")).length,
      churnRate: live + terminated ? terminated / (live + terminated) : null,
      dueNext7: { count: dueSoon.length, kobo: due },
    },
    controls: {
      ...closeProblems(paidDays.map((d) => ({ day: d.day, kobo: n(d.kobo), count: n(d.count) })), closes, today),
      daysClosed: closes.length,
      paystackUnmatched: unmatched,
      paystack: Object.fromEntries(paystackCur.map((r) => [r.status, { count: r._count, kobo: n(r._sum.amountKobo) }])),
      lastRun: lastRun ? { mode: lastRun.mode, trigger: lastRun.trigger, at: lastRun.finishedAt ?? lastRun.startedAt, finished: !!lastRun.finishedAt, tripped: lastRun.tripped } : null,
      manual: manual.map((e) => ({ id: e.id.toString(), kind: e.kind, kobo: e.amountKobo, description: e.description, at: e.createdAt, customer: e.customer, by: e.actorId ? actors.get(e.actorId) ?? null : null })),
    },
    operations: await operations(organizationId, inventoryOn),
  };
}

/** The network and field work as they bear on money: customers who cannot use what they pay for. */
async function operations(organizationId: string, inventoryOn: boolean) {
  const [monitoring, incidents] = await Promise.all([hasModule(organizationId, "monitoring"), hasModule(organizationId, "incidents")]);
  const open = { notIn: ["RESOLVED", "CLOSED"] as Array<"RESOLVED" | "CLOSED"> };
  const [devices, onts, openIncidents, affected, jobs, stock] = await Promise.all([
    monitoring ? prisma.nmsDevice.groupBy({ by: ["state"], where: { organizationId, enabled: true }, _count: true }) : null,
    monitoring ? prisma.nmsOnt.groupBy({ by: ["status"], where: { organizationId, status: { not: "REMOVED" } }, _count: true }) : null,
    incidents ? prisma.incident.count({ where: { organizationId, status: open } }) : null,
    incidents ? prisma.incidentCustomer.findMany({ where: { organizationId, incident: { status: open } }, distinct: ["customerId"], select: { customerId: true } }) : null,
    prisma.fieldJob.count({ where: { organizationId, status: { in: ["OPEN", "ASSIGNED", "EN_ROUTE", "ON_SITE"] } } }),
    inventoryOn ? stockLevels(organizationId) : null,
  ]);
  return {
    devices: devices ? { total: devices.reduce((s, d) => s + d._count, 0), down: devices.find((d) => d.state === "DOWN")?._count ?? 0 } : null,
    onts: onts ? { total: onts.reduce((s, d) => s + d._count, 0), offline: onts.filter((o) => o.status !== "ONLINE").reduce((s, o) => s + o._count, 0) } : null,
    incidents: openIncidents === null ? null : { open: openIncidents, customersAffected: affected?.length ?? 0 },
    jobsOpen: jobs,
    stock: stock ? { low: stock.filter((l) => l.low).length, valueKobo: stock.reduce((s, l) => s + l.valueKobo, 0) } : null,
  };
}

export type AccountsOverview = Awaited<ReturnType<typeof accountsOverview>>;
