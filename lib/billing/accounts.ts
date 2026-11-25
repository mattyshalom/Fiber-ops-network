import type { Prisma } from "@prisma/client";
import { chargeFor, localDay } from "@/lib/billing/cycle";
import { prisma } from "@/lib/prisma";
import { rollupTimeZone } from "@/lib/nms/rollups";

/**
 * Accounts desk (docs/p11-modules.md §8, §18): a day's takings, refunds and Paystack payments, the
 * daily close, debtors by age and a ledger export for the accounting package.
 */
export const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Start and end of a local day (default today). */
export function dayBounds(day: string | null | undefined, now = new Date(), tz = rollupTimeZone()) {
  const at = day && DAY_RE.test(day) ? new Date(`${day}T12:00:00Z`) : now;
  const d = localDay(at, tz, 0);
  return { day: d.date, start: d.start, end: localDay(at, tz, 1).start, today: localDay(now, tz, 0).date };
}

type Totals = Record<string, { count: number; kobo: number }>;

async function paymentTotals(organizationId: string, start: Date, end: Date) {
  const rows = await prisma.ledgerEntry.groupBy({ by: ["method"], where: { organizationId, kind: "PAYMENT", createdAt: { gte: start, lt: end } }, _count: true, _sum: { amountKobo: true } });
  const totals: Totals = {};
  for (const r of rows) totals[r.method ?? "OTHER"] = { count: r._count, kobo: r._sum.amountKobo ?? 0 };
  return { totals, totalKobo: rows.reduce((n, r) => n + (r._sum.amountKobo ?? 0), 0), count: rows.reduce((n, r) => n + r._count, 0) };
}

const sameTotals = (a: Totals, b: Totals) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => a[k]?.kobo === b[k]?.kobo && a[k]?.count === b[k]?.count);
};

/** The day: takings by method and each payment, refunds, Paystack, and whether it was closed. */
export async function accountsDay(organizationId: string, day?: string | null, now = new Date()) {
  const b = dayBounds(day, now);
  const inDay = { gte: b.start, lt: b.end };
  const [sum, payments, refunds, paystack, unmatched, close] = await Promise.all([
    paymentTotals(organizationId, b.start, b.end),
    prisma.ledgerEntry.findMany({ where: { organizationId, kind: "PAYMENT", createdAt: inDay }, orderBy: { createdAt: "asc" }, take: 500,
      select: { id: true, amountKobo: true, method: true, reference: true, createdAt: true, actorId: true, customer: { select: { id: true, accountRef: true, name: true } } } }),
    prisma.ledgerEntry.findMany({ where: { organizationId, kind: "REFUND", createdAt: inDay }, orderBy: { createdAt: "asc" },
      select: { id: true, amountKobo: true, description: true, createdAt: true, actorId: true, customer: { select: { id: true, accountRef: true, name: true } } } }),
    prisma.paystackTransaction.groupBy({ by: ["status"], where: { organizationId, createdAt: inDay }, _count: true, _sum: { amountKobo: true } }),
    prisma.paystackTransaction.count({ where: { organizationId, status: "UNMATCHED" } }),
    prisma.billingDayClose.findUnique({ where: { organizationId_day: { organizationId, day: b.day } }, select: { totals: true, totalKobo: true, note: true, closedAt: true, closedBy: { select: { displayName: true } } } }),
  ]);
  const actorIds = [...new Set([...payments, ...refunds].flatMap((p) => (p.actorId ? [p.actorId] : [])))];
  const actors = new Map((await prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, displayName: true } })).map((u) => [u.id, u.displayName]));
  return {
    day: b.day, today: b.today, isToday: b.day === b.today,
    takings: { ...sum, payments: payments.map((p) => ({ id: p.id.toString(), at: p.createdAt, kobo: p.amountKobo, method: p.method ?? "OTHER", reference: p.reference, customer: p.customer, by: p.actorId ? actors.get(p.actorId) ?? null : "Paystack / automatic" })) },
    refunds: refunds.map((r) => ({ id: r.id.toString(), at: r.createdAt, kobo: r.amountKobo, description: r.description, customer: r.customer, by: r.actorId ? actors.get(r.actorId) ?? null : null })),
    paystack: { byStatus: Object.fromEntries(paystack.map((p) => [p.status, { count: p._count, kobo: p._sum.amountKobo ?? 0 }])), unmatchedNow: unmatched },
    close: close ? { at: close.closedAt, by: close.closedBy?.displayName ?? null, note: close.note, totalKobo: close.totalKobo, changedSince: !sameTotals(close.totals as Totals, sum.totals) } : null,
  };
}

/** Confirm a day's takings (today or earlier). Closing again replaces the earlier close. */
export async function closeDay(organizationId: string, actorId: string, day: string, note: string | null, now = new Date()) {
  const b = dayBounds(day, now);
  if (b.day > b.today) throw new Error("A day in the future cannot be closed.");
  const sum = await paymentTotals(organizationId, b.start, b.end);
  const data = { totals: sum.totals as Prisma.InputJsonValue, totalKobo: sum.totalKobo, note, closedById: actorId, closedAt: now };
  await prisma.$transaction([
    prisma.billingDayClose.upsert({ where: { organizationId_day: { organizationId, day: b.day } }, create: { organizationId, day: b.day, ...data }, update: data }),
    prisma.auditEvent.create({ data: { organizationId, actorId, action: "BILLING_DAY_CLOSED", entityType: "BillingDayClose", entityId: b.day,
      details: { label: `Day ${b.day} closed: ₦${(sum.totalKobo / 100).toLocaleString("en-NG")} in ${sum.count} payment(s)${note ? ` — ${note}` : ""}`, totals: sum.totals as Prisma.InputJsonValue } } }),
  ]);
  return { day: b.day, totalKobo: sum.totalKobo, count: sum.count };
}

export const AGE_BUCKETS = ["0-30", "31-60", "61-90", "90+"] as const;

/** Customers with services not live who owe money, by how long since their paid period ended. */
export async function debtors(organizationId: string, now = new Date()) {
  const subs = await prisma.subscription.findMany({ where: { organizationId, status: { in: ["GRACE", "SUSPENDED"] } },
    select: { customerId: true, status: true, paidUntil: true, plan: { select: { priceKobo: true, vatPercent: true, vatInclusive: true } } } });
  const byCustomer = new Map<string, { charge: number; since: Date | null; suspended: boolean }>();
  for (const s of subs) {
    const c = byCustomer.get(s.customerId) ?? { charge: 0, since: null, suspended: false };
    c.charge += chargeFor(s.plan);
    if (s.paidUntil && (!c.since || s.paidUntil < c.since)) c.since = s.paidUntil;
    c.suspended ||= s.status === "SUSPENDED";
    byCustomer.set(s.customerId, c);
  }
  const ids = [...byCustomer.keys()];
  const [balances, customers] = await Promise.all([
    prisma.ledgerEntry.groupBy({ by: ["customerId"], where: { customerId: { in: ids } }, _sum: { amountKobo: true } }),
    prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, accountRef: true, name: true, phone: true } }),
  ]);
  const balance = new Map(balances.map((b) => [b.customerId, b._sum.amountKobo ?? 0]));
  const rows = customers.flatMap((c) => {
    const d = byCustomer.get(c.id)!;
    const owed = Math.max(0, d.charge - (balance.get(c.id) ?? 0));
    if (!owed) return [];
    const days = d.since ? Math.max(0, Math.floor((now.getTime() - d.since.getTime()) / 86_400_000)) : 0;
    const bucket = days <= 30 ? "0-30" : days <= 60 ? "31-60" : days <= 90 ? "61-90" : "90+";
    return [{ ...c, owedKobo: owed, days, bucket, status: d.suspended ? "SUSPENDED" : "GRACE" }];
  }).sort((a, b) => b.days - a.days || b.owedKobo - a.owedKobo);
  const buckets = Object.fromEntries(AGE_BUCKETS.map((k) => [k, { count: 0, kobo: 0 }])) as Record<(typeof AGE_BUCKETS)[number], { count: number; kobo: number }>;
  for (const r of rows) { buckets[r.bucket as (typeof AGE_BUCKETS)[number]].count += 1; buckets[r.bucket as (typeof AGE_BUCKETS)[number]].kobo += r.owedKobo; }
  return { buckets, totalKobo: rows.reduce((n, r) => n + r.owedKobo, 0), customers: rows.slice(0, 100) };
}

const naira = (kobo: number) => (kobo / 100).toFixed(2);
const csvCell = (v: string | number | null) => {
  const s = String(v ?? "");
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; // no formulas in spreadsheets
  return /[",\n]/.test(safe) || safe !== s ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** Every ledger entry between two local days (inclusive), for the accounting package. */
export async function ledgerCsv(organizationId: string, from: string, to: string, now = new Date()) {
  const a = dayBounds(from, now); const b = dayBounds(to, now);
  const rows = await prisma.ledgerEntry.findMany({ where: { organizationId, createdAt: { gte: a.start, lt: b.end } }, orderBy: { id: "asc" }, take: 50_000,
    select: { id: true, createdAt: true, kind: true, method: true, reference: true, amountKobo: true, description: true, customer: { select: { accountRef: true, name: true } } } });
  const tz = rollupTimeZone();
  const date = (d: Date) => d.toLocaleString("sv-SE", { timeZone: tz }).replace(" ", "T");
  const header = ["Entry", "Date and time", "Account", "Customer", "Type", "Method", "Reference", "Amount (NGN)", "Description"];
  const lines = rows.map((r) => [r.id.toString(), date(r.createdAt), r.customer.accountRef, r.customer.name, r.kind, r.method ?? "", r.reference ?? "", naira(r.amountKobo), r.description].map(csvCell).join(","));
  return { csv: `﻿${[header.join(","), ...lines].join("\r\n")}\r\n`, count: rows.length, from: a.day, to: b.day };
}
