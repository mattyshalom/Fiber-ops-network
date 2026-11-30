import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";
import { balances } from "@/lib/billing/ledger";
import { readDocumentSettings, docKindOf, docNumber } from "@/lib/billing/documents";
import { statementRange } from "@/lib/billing/statement-range";
import { prisma } from "@/lib/prisma";
import { workbook, xlsxResponse } from "@/lib/xlsx/writer";

const money = (kobo: number) => ({ money: kobo / 100 });

/**
 * GET /api/billing/export?from=YYYY-MM-DD&to=YYYY-MM-DD (or ?months=N) — billing as an Excel
 * workbook (T11): subscribers with their wallet now, payments and charges (invoices) in the period.
 * Accounts and administrators.
 */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const range = statementRange(new URL(request.url).searchParams);
  if ("error" in range) return NextResponse.json({ error: range.error }, { status: 400 });
  const org = session.organizationId;
  const [o, subs, entries] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: org }, select: { settings: true } }),
    prisma.subscription.findMany({ where: { organizationId: org }, orderBy: { customer: { accountRef: "asc" } },
      select: { customerId: true, username: true, accessType: true, status: true, paidUntil: true, termMonths: true, discountPercent: true, createdAt: true, plan: { select: { name: true, priceKobo: true } }, customer: { select: { accountRef: true, name: true, phone: true, email: true } } } }),
    prisma.ledgerEntry.findMany({ where: { organizationId: org, createdAt: { gte: range.from, lt: range.to } }, orderBy: { id: "asc" }, take: 100_000,
      select: { id: true, kind: true, amountKobo: true, description: true, reference: true, method: true, docNumber: true, vatPercent: true, createdAt: true, customer: { select: { accountRef: true, name: true } } } }),
  ]);
  const wallet = await balances([...new Set(subs.map((s) => s.customerId))]);
  const d = readDocumentSettings(o.settings);
  const doc = (e: (typeof entries)[number]) => { const k = docKindOf(e.kind); return k ? docNumber(k, e.docNumber, d) : null; };
  const payments = entries.filter((e) => e.kind === "PAYMENT");
  const charges = entries.filter((e) => e.kind === "RENEWAL" || e.kind === "FEE");
  const other = entries.filter((e) => !["PAYMENT", "RENEWAL", "FEE"].includes(e.kind));
  const file = workbook([
    { name: "Subscribers", columns: [{ header: "Account", width: 14 }, { header: "Name", width: 26 }, { header: "Phone", width: 16 }, { header: "E-mail", width: 24 }, { header: "Plan", width: 20 }, { header: "Monthly price (NGN)", width: 18 }, { header: "Pays every (months)", width: 18 }, { header: "Discount %", width: 12 }, { header: "Status", width: 12 }, { header: "Paid until", width: 18 }, { header: "Login", width: 18 }, { header: "Wallet now (NGN)", width: 18 }, { header: "Since", width: 18 }],
      rows: subs.map((s) => [s.customer.accountRef, s.customer.name, s.customer.phone, s.customer.email, s.plan.name, money(s.plan.priceKobo), s.termMonths, s.discountPercent || null, s.status.toLowerCase(), s.paidUntil, s.username, money(wallet.get(s.customerId) ?? 0), s.createdAt]) },
    { name: "Payments", columns: [{ header: "Date", width: 18 }, { header: "Receipt", width: 14 }, { header: "Account", width: 14 }, { header: "Customer", width: 26 }, { header: "Amount (NGN)", width: 16 }, { header: "Method", width: 12 }, { header: "Reference", width: 24 }],
      rows: payments.map((e) => [e.createdAt, doc(e), e.customer.accountRef, e.customer.name, money(e.amountKobo), e.method?.toLowerCase() ?? null, e.reference]) },
    { name: "Charges (invoices)", columns: [{ header: "Date", width: 18 }, { header: "Invoice", width: 14 }, { header: "Account", width: 14 }, { header: "Customer", width: 26 }, { header: "What", width: 50 }, { header: "Amount (NGN)", width: 16 }, { header: "VAT %", width: 8 }, { header: "VAT included (NGN)", width: 18 }],
      rows: charges.map((e) => { const amt = -e.amountKobo; const vat = e.vatPercent ? amt - Math.round(amt / (1 + e.vatPercent / 100)) : null; return [e.createdAt, doc(e), e.customer.accountRef, e.customer.name, e.description, money(amt), e.vatPercent, vat === null ? null : money(vat)]; }) },
    { name: "Adjustments and refunds", columns: [{ header: "Date", width: 18 }, { header: "Kind", width: 12 }, { header: "Account", width: 14 }, { header: "Customer", width: 26 }, { header: "Why", width: 50 }, { header: "Amount (NGN)", width: 16 }],
      rows: other.map((e) => [e.createdAt, e.kind.toLowerCase(), e.customer.accountRef, e.customer.name, e.description, money(e.amountKobo)]) },
  ]);
  return xlsxResponse(file, `billing-${range.from.toISOString().slice(0, 10)}-to-${new Date(range.to.getTime() - 1).toISOString().slice(0, 10)}.xlsx`);
}
