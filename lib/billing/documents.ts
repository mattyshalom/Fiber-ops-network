import { z } from "zod";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { PdfDocument, wrap } from "@/lib/pdf/writer";
import { prisma } from "@/lib/prisma";

/**
 * Billing documents as PDF (docs/p13-operations-platform-plan.md T9): an invoice for each charge
 * (renewal, installation, equipment and other fees), a receipt for each payment, and statements.
 * Numbers come from the ledger (LedgerEntry.docNumber, one gap-free sequence per organization and
 * type). The organization's details on them are an administrator setting.
 */

export const documentSettingsSchema = z.object({
  legalName: z.string().trim().max(120).default(""),
  address: z.string().trim().max(300).default(""),
  phone: z.string().trim().max(60).default(""),
  email: z.string().trim().max(120).default(""),
  /** Tax identification number (TIN) and company registration number, when registered. */
  taxId: z.string().trim().max(40).default(""),
  rcNumber: z.string().trim().max(40).default(""),
  /** How to pay by transfer, printed on invoices and statements. */
  bankDetails: z.string().trim().max(300).default(""),
  footer: z.string().trim().max(300).default(""),
  invoicePrefix: z.string().trim().regex(/^[A-Z0-9-]{1,8}$/, "Use 1–8 capital letters, digits or -.").default("INV"),
  receiptPrefix: z.string().trim().regex(/^[A-Z0-9-]{1,8}$/, "Use 1–8 capital letters, digits or -.").default("RCT"),
  /**
   * E-mail receipts / invoices to customers automatically (2026-12-01): when it was switched on, or null
   * when off. Only documents made from that moment are sent, never older ones. Set by the server.
   */
  emailReceiptsFrom: z.string().datetime().nullable().default(null),
  emailInvoicesFrom: z.string().datetime().nullable().default(null),
});
export type DocumentSettings = z.infer<typeof documentSettingsSchema>;
export function readDocumentSettings(settings: unknown): DocumentSettings {
  const parsed = documentSettingsSchema.safeParse((settings as { billingDocuments?: unknown } | null)?.billingDocuments ?? {});
  return parsed.success ? parsed.data : documentSettingsSchema.parse({});
}

export type DocKind = "INVOICE" | "RECEIPT";
export const docKindOf = (kind: string): DocKind | null => (kind === "PAYMENT" ? "RECEIPT" : kind === "RENEWAL" || kind === "FEE" ? "INVOICE" : null);
export const docNumber = (kind: DocKind, n: number | null, s: Pick<DocumentSettings, "invoicePrefix" | "receiptPrefix">) => (n === null ? null : `${kind === "RECEIPT" ? s.receiptPrefix : s.invoicePrefix}-${String(n).padStart(6, "0")}`);

const money = (kobo: number) => `NGN ${(kobo / 100).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: rollupTimeZone(), day: "2-digit", month: "short", year: "numeric" }).format(d);
const GREY: [number, number, number] = [0.42, 0.45, 0.5];
const LIGHT: [number, number, number] = [0.95, 0.96, 0.97];
const M = 48; // margin

type Org = { name: string; d: DocumentSettings };
type Customer = { name: string; accountRef: string; address: string | null; email: string | null; phone: string | null };

function header(pdf: PdfDocument, org: Org, title: string, number: string | null, issued: Date) {
  const right = pdf.width - M;
  pdf.text(org.d.legalName || org.name, M, 60, { size: 16, bold: true });
  let y = 76;
  for (const line of [org.d.address, [org.d.phone, org.d.email].filter(Boolean).join(" · "), [org.d.taxId && `TIN ${org.d.taxId}`, org.d.rcNumber && `RC ${org.d.rcNumber}`].filter(Boolean).join(" · ")].filter(Boolean)) {
    y = pdf.paragraph(line, M, y, 300, { size: 9, color: GREY, leading: 12 });
  }
  pdf.text(title, right, 60, { size: 18, bold: true, align: "right" });
  if (number) pdf.text(number, right, 78, { size: 10, align: "right" });
  pdf.text(`Date: ${date(issued)}`, right, 92, { size: 9, color: GREY, align: "right" });
  return Math.max(y, 100) + 14;
}

function billTo(pdf: PdfDocument, c: Customer, y: number, label = "Bill to") {
  pdf.text(label.toUpperCase(), M, y, { size: 8, bold: true, color: GREY });
  pdf.text(c.name, M, y + 14, { size: 11, bold: true });
  let yy = y + 28;
  yy = pdf.paragraph(`Account ${c.accountRef}`, M, yy, 300, { size: 9, leading: 12 });
  if (c.address) yy = pdf.paragraph(c.address, M, yy, 300, { size: 9, color: GREY, leading: 12 });
  if (c.email || c.phone) yy = pdf.paragraph([c.phone, c.email].filter(Boolean).join(" · "), M, yy, 300, { size: 9, color: GREY, leading: 12 });
  return yy + 12;
}

function footer(pdf: PdfDocument, org: Org) {
  const lines = [org.d.bankDetails && `Pay by transfer: ${org.d.bankDetails}`, org.d.footer].filter(Boolean) as string[];
  let y = pdf.height - 40 - lines.length * 12;
  pdf.line(M, y - 8, pdf.width - M, y - 8);
  for (const l of lines) y = pdf.paragraph(l, M, y, pdf.width - 2 * M, { size: 8, color: GREY, leading: 11 });
}

async function context(organizationId: string, customerId: string) {
  const [org, customer] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true, settings: true } }),
    prisma.customer.findFirstOrThrow({ where: { id: customerId, organizationId }, select: { name: true, accountRef: true, address: true, email: true, phone: true } }),
  ]);
  return { org: { name: org.name, d: readDocumentSettings(org.settings) }, customer };
}

/** An invoice (charge) or receipt (payment) for one ledger entry. Null when the entry has no document. */
export async function entryDocument(organizationId: string, entryId: bigint, customerId?: string) {
  const e = await prisma.ledgerEntry.findFirst({ where: { id: entryId, organizationId, ...(customerId ? { customerId } : {}) },
    include: { subscription: { select: { username: true, plan: { select: { name: true } } } } } });
  if (!e) return null;
  const kind = docKindOf(e.kind);
  if (!kind) return null;
  const { org, customer } = await context(organizationId, e.customerId);
  const number = docNumber(kind, e.docNumber, org.d);
  const pdf = new PdfDocument({ title: `${kind === "RECEIPT" ? "Receipt" : "Invoice"} ${number ?? ""}`.trim(), author: org.d.legalName || org.name });
  let y = header(pdf, org, kind === "RECEIPT" ? "RECEIPT" : "INVOICE", number, e.createdAt);
  y = billTo(pdf, customer, y, kind === "RECEIPT" ? "Received from" : "Bill to");
  const amount = Math.abs(e.amountKobo);
  const right = pdf.width - M;

  // One line: what it is for, and the amount.
  pdf.rect(M, y, pdf.width - 2 * M, 20, LIGHT);
  pdf.text("DESCRIPTION", M + 8, y + 13, { size: 8, bold: true, color: GREY });
  pdf.text("AMOUNT", right - 8, y + 13, { size: 8, bold: true, color: GREY, align: "right" });
  y += 34;
  const what = kind === "RECEIPT" ? `Payment${e.method ? ` by ${e.method.toLowerCase()}` : ""}${e.reference ? ` · reference ${e.reference}` : ""}` : e.description;
  const after = pdf.paragraph(what, M + 8, y, pdf.width - 2 * M - 140, { size: 10 });
  pdf.text(money(amount), right - 8, y, { size: 10, align: "right" });
  y = after;
  if (kind === "INVOICE" && e.subscription) y = pdf.paragraph(`Service: ${e.subscription.plan.name}${e.subscription.username ? ` (login ${e.subscription.username})` : ""}`, M + 8, y, 360, { size: 9, color: GREY });
  if (e.periodFrom && e.periodTo) y = pdf.paragraph(`Period: ${date(e.periodFrom)} to ${date(e.periodTo)}`, M + 8, y, 360, { size: 9, color: GREY });
  y += 10;
  pdf.line(M, y, right, y);
  y += 18;

  const row = (label: string, value: string, bold = false) => { pdf.text(label, right - 150, y, { size: 10, bold, align: "right" }); pdf.text(value, right - 8, y, { size: 10, bold, align: "right" }); y += 16; };
  if (kind === "INVOICE" && e.vatPercent) {
    const net = Math.round(amount / (1 + e.vatPercent / 100));
    row("Subtotal", money(net)); row(`VAT ${e.vatPercent} %`, money(amount - net));
  }
  row(kind === "RECEIPT" ? "Amount received" : "Total", money(amount), true);
  y += 8;
  const note = kind === "RECEIPT" ? "Thank you. This amount was added to your account balance." : "Charged to your account balance (prepaid).";
  pdf.paragraph(note, M, y, pdf.width - 2 * M, { size: 9, color: GREY });
  footer(pdf, org);
  return { pdf: pdf.toBuffer(), filename: `${number ?? `${kind.toLowerCase()}-${e.id}`}.pdf` };
}

/** A statement: opening balance, every entry between two dates with a running balance, closing balance. */
export async function statementDocument(organizationId: string, customerId: string, from: Date, to: Date) {
  const { org, customer } = await context(organizationId, customerId);
  const [before, entries] = await Promise.all([
    prisma.ledgerEntry.aggregate({ where: { organizationId, customerId, createdAt: { lt: from } }, _sum: { amountKobo: true } }),
    prisma.ledgerEntry.findMany({ where: { organizationId, customerId, createdAt: { gte: from, lt: to } }, orderBy: { id: "asc" } }),
  ]);
  const pdf = new PdfDocument({ title: `Statement ${customer.accountRef}`, author: org.d.legalName || org.name });
  let y = header(pdf, org, "STATEMENT", null, new Date());
  y = billTo(pdf, customer, y, "Account");
  pdf.text(`${date(from)} to ${date(new Date(to.getTime() - 1))}`, pdf.width - M, y - 40, { size: 10, bold: true, align: "right" });
  const cols = { date: M + 6, doc: M + 78, what: M + 156, debit: pdf.width - M - 150, credit: pdf.width - M - 80, balance: pdf.width - M - 6 };
  const head = () => {
    pdf.rect(M, y, pdf.width - 2 * M, 20, LIGHT);
    for (const [label, x, align] of [["DATE", cols.date, "left"], ["DOCUMENT", cols.doc, "left"], ["DESCRIPTION", cols.what, "left"], ["CHARGE", cols.debit, "right"], ["PAYMENT", cols.credit, "right"], ["BALANCE", cols.balance, "right"]] as const) {
      pdf.text(label, x, y + 13, { size: 7, bold: true, color: GREY, align });
    }
    y += 32;
  };
  head();
  let balance = before._sum.amountKobo ?? 0;
  pdf.text("Opening balance", cols.what, y, { size: 9, bold: true }); pdf.text(money(balance), cols.balance, y, { size: 9, bold: true, align: "right" }); y += 16;
  let charged = 0; let paid = 0;
  for (const e of entries) {
    const lines = pdfLines(e.description, cols.debit - cols.what - 70);
    if (y + lines.length * 12 > pdf.height - 90) { footer(pdf, org); pdf.addPage(); y = 50; head(); }
    balance += e.amountKobo;
    if (e.amountKobo < 0) charged -= e.amountKobo; else paid += e.amountKobo;
    const kind = docKindOf(e.kind);
    pdf.text(date(e.createdAt), cols.date, y, { size: 8 });
    pdf.text(kind ? docNumber(kind, e.docNumber, org.d) ?? "" : "", cols.doc, y, { size: 8 });
    lines.forEach((l, i) => pdf.text(l, cols.what, y + i * 11, { size: 8 }));
    if (e.amountKobo < 0) pdf.text(money(-e.amountKobo), cols.debit, y, { size: 8, align: "right" });
    else pdf.text(money(e.amountKobo), cols.credit, y, { size: 8, align: "right" });
    pdf.text(money(balance), cols.balance, y, { size: 8, align: "right" });
    y += Math.max(1, lines.length) * 11 + 5;
  }
  if (!entries.length) { pdf.text("No entries in this period.", cols.what, y, { size: 9, color: GREY }); y += 16; }
  pdf.line(M, y, pdf.width - M, y); y += 16;
  // Totals: labels in one column, amounts right-aligned under the balance column.
  const total = (label: string, value: number, yy: number, bold = false) => { pdf.text(label, cols.balance - 120, yy, { size: bold ? 10 : 9, bold, align: "right" }); pdf.text(money(value), cols.balance, yy, { size: bold ? 10 : 9, bold, align: "right" }); };
  total("Charges in the period", charged, y); total("Payments in the period", paid, y + 14); total("Closing balance", balance, y + 30, true);
  pdf.paragraph(balance >= 0 ? "A positive balance is credit in your account, used for your next renewals." : "A negative balance is an amount due.", M, y + 52, pdf.width - 2 * M, { size: 8, color: GREY });
  footer(pdf, org);
  return { pdf: pdf.toBuffer(), filename: `statement-${customer.accountRef}-${from.toISOString().slice(0, 10)}.pdf`.replace(/[^A-Za-z0-9._-]/g, "_"), entries: entries.length, closingKobo: balance };
}

const pdfLines = (text: string, max: number) => wrap(text, max, 8).slice(0, 4);

/** Answer with a PDF file. */
export function pdfResponse(file: { pdf: Buffer; filename: string }, inline = false) {
  return new Response(new Uint8Array(file.pdf), { headers: {
    "Content-Type": "application/pdf", "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${file.filename.replace(/"/g, "")}"`,
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } });
}
