import type { LedgerKind } from "@prisma/client";
import { docKindOf, docNumber, entryDocument, readDocumentSettings, type DocKind } from "@/lib/billing/documents";
import { naira } from "@/lib/billing/ledger";
import { sendMail, smtpConfig, type MailMessage, type SmtpConfig } from "@/lib/mailer";
import { moduleWhere } from "@/lib/modules";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/**
 * E-mailing invoices and receipts to customers, with the PDF attached (2026-12-01).
 *
 *  - Automatic: an organization switches on receipts and / or invoices (Billing cycle → Invoices and
 *    receipts). Only documents made from that moment are e-mailed, once each; older ones never are.
 *    The billing worker queues them (planDocumentEmails) and sends them (sendDocumentEmails).
 *  - By staff: "E-mail" on a document sends it now (emailDocumentNow), to the customer's address or
 *    one typed in; audited.
 *  - Sent from the server's SMTP address (SMTP_FROM); replies go to the organization's own e-mail on
 *    its documents. A failure is tried 3 times, 10 minutes apart, then left FAILED for staff to see.
 *    No address, or no SMTP on the server: NOT_SENT, with the reason.
 */

export const MAX_TRIES = 3;
const RETRY_MS = 10 * 60_000;
export const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/;

export class DocumentEmailError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const day = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: rollupTimeZone(), day: "numeric", month: "long", year: "numeric" }).format(d);

/** What the e-mail says (the PDF is attached). */
export function documentEmailText(kind: DocKind, v: { org: string; name: string; account: string; number: string | null; amountKobo: number; date: Date; what: string; portalUrl: string | null }) {
  const ref = v.number ? ` ${v.number}` : "";
  const portal = v.portalUrl ? `\n\nYour account, statements and online payment: ${v.portalUrl}` : "";
  const subject = kind === "RECEIPT" ? `Receipt${ref}: payment of ${naira(v.amountKobo)} received` : `Invoice${ref} from ${v.org}`;
  const body = kind === "RECEIPT"
    ? `Thank you: we received your payment of ${naira(v.amountKobo)} on ${day(v.date)}. Your receipt${ref} is attached.`
    : `Your invoice${ref} for ${v.what} (${naira(v.amountKobo)}, ${day(v.date)}) is attached.`;
  return { subject, text: `Hello ${v.name},\n\n${body}\n\nAccount ${v.account}.${portal}\n\n${v.org}` };
}

/** Which ledger entries an organization e-mails automatically, and from when. */
export function autoRules(settings: unknown) {
  const d = readDocumentSettings(settings);
  const rules: Array<{ kinds: LedgerKind[]; from: Date }> = [];
  if (d.emailReceiptsFrom) rules.push({ kinds: ["PAYMENT"], from: new Date(d.emailReceiptsFrom) });
  if (d.emailInvoicesFrom) rules.push({ kinds: ["RENEWAL", "FEE"], from: new Date(d.emailInvoicesFrom) });
  return rules;
}

/** Queue the automatic e-mail for each new invoice / receipt in organizations that switched it on. */
export async function planDocumentEmails(limit = 500, organizationId?: string) {
  const orgs = await prisma.organization.findMany({ where: { ...moduleWhere("subscribers"), ...(organizationId ? { id: organizationId } : {}) }, select: { id: true, settings: true } });
  let queued = 0;
  for (const org of orgs) {
    const rules = autoRules(org.settings);
    if (!rules.length) continue;
    const entries = await prisma.ledgerEntry.findMany({
      where: { organizationId: org.id, OR: rules.map((r) => ({ kind: { in: r.kinds }, createdAt: { gte: r.from } })), documentEmails: { none: { trigger: "AUTO" } } },
      select: { id: true, customerId: true }, orderBy: { id: "asc" }, take: limit,
    });
    if (!entries.length) continue;
    queued += (await prisma.billingDocumentEmail.createMany({ data: entries.map((e) => ({ organizationId: org.id, customerId: e.customerId, ledgerEntryId: e.id, trigger: "AUTO", autoKey: `AUTO:${e.id}` })), skipDuplicates: true })).count;
  }
  return queued;
}

type Send = (config: SmtpConfig, message: MailMessage) => Promise<unknown>;

/** Build and send one queued e-mail; records the result. The row must already be claimed (lastTriedAt set). */
async function deliver(id: bigint, config: SmtpConfig | null, send: Send) {
  const row = await prisma.billingDocumentEmail.findUniqueOrThrow({ where: { id }, include: {
    customer: { select: { name: true, accountRef: true, email: true } }, organization: { select: { id: true, name: true, settings: true } },
    ledgerEntry: { select: { id: true, kind: true, amountKobo: true, description: true, createdAt: true, docNumber: true } } } });
  const finish = (data: { status: string; lastError?: string | null; toAddress?: string | null; sent?: boolean }) => prisma.billingDocumentEmail.update({ where: { id },
    data: { status: data.status, lastError: data.lastError ?? null, attempts: { increment: 1 }, ...(data.toAddress !== undefined ? { toAddress: data.toAddress } : {}), ...(data.sent ? { sentAt: new Date() } : {}) } });
  const to = (row.toAddress ?? row.customer.email ?? "").trim();
  const kind = docKindOf(row.ledgerEntry.kind);
  if (!kind) return finish({ status: "NOT_SENT", lastError: "This entry has no invoice or receipt." });
  if (!to) return finish({ status: "NOT_SENT", lastError: "The customer has no e-mail address." });
  if (!EMAIL.test(to)) return finish({ status: "NOT_SENT", lastError: `"${to.slice(0, 80)}" is not an e-mail address.`, toAddress: to });
  if (!config) return finish({ status: "NOT_SENT", lastError: "E-mail (SMTP) is not set up on the server.", toAddress: to });
  const doc = await entryDocument(row.organizationId, row.ledgerEntryId);
  if (!doc) return finish({ status: "NOT_SENT", lastError: "This entry has no invoice or receipt." });
  const d = readDocumentSettings(row.organization.settings);
  const appUrl = process.env.APP_URL?.trim().replace(/\/$/, "");
  const m = documentEmailText(kind, { org: d.legalName || row.organization.name, name: row.customer.name, account: row.customer.accountRef, number: docNumber(kind, row.ledgerEntry.docNumber, d),
    amountKobo: Math.abs(row.ledgerEntry.amountKobo), date: row.ledgerEntry.createdAt, what: row.ledgerEntry.description, portalUrl: appUrl ? `${appUrl}/my/${row.organization.id}` : null });
  try {
    await send(config, { to, subject: m.subject, text: m.text, ...(d.email && EMAIL.test(d.email) ? { replyTo: d.email } : {}), attachments: [{ filename: doc.filename, content: doc.pdf, contentType: "application/pdf" }] });
    return finish({ status: "SENT", toAddress: to, sent: true });
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    return finish({ status: row.attempts + 1 >= MAX_TRIES ? "FAILED" : "PENDING", lastError: message, toAddress: to });
  }
}

/** Take a row for sending; false when another process has it (or tried it in the last 10 minutes). */
async function claim(id: bigint, now: Date) {
  const n = await prisma.billingDocumentEmail.updateMany({ where: { id, status: "PENDING", OR: [{ lastTriedAt: null }, { lastTriedAt: { lt: new Date(now.getTime() - RETRY_MS) } }] }, data: { lastTriedAt: now } });
  return n.count === 1;
}

/** Send queued e-mails (billing worker, every cycle). */
export async function sendDocumentEmails(limit = 20, config: SmtpConfig | null = smtpConfig(), send: Send = sendMail, now = new Date(), organizationId?: string) {
  const due = await prisma.billingDocumentEmail.findMany({
    where: { status: "PENDING", organization: moduleWhere("subscribers"), ...(organizationId ? { organizationId } : {}), OR: [{ lastTriedAt: null }, { lastTriedAt: { lt: new Date(now.getTime() - RETRY_MS) } }] },
    select: { id: true }, orderBy: { id: "asc" }, take: limit,
  });
  let sent = 0;
  for (const { id } of due) {
    if (!(await claim(id, now))) continue;
    if ((await deliver(id, config, send)).status === "SENT") sent++;
  }
  return { pending: due.length, sent };
}

/** Staff: e-mail this invoice or receipt now, to the customer's address or `to`. */
export async function emailDocumentNow(actor: { id: string; organizationId: string }, entryId: bigint, to?: string | null, config: SmtpConfig | null = smtpConfig(), send: Send = sendMail) {
  const entry = await prisma.ledgerEntry.findFirst({ where: { id: entryId, organizationId: actor.organizationId }, select: { id: true, kind: true, customerId: true, docNumber: true, customer: { select: { email: true } }, organization: { select: { settings: true } } } });
  if (!entry) throw new DocumentEmailError("Document not found.", 404);
  const kind = docKindOf(entry.kind);
  if (!kind) throw new DocumentEmailError("This entry has no invoice or receipt.", 404);
  const address = (to ?? entry.customer.email ?? "").trim();
  if (!address) throw new DocumentEmailError("The customer has no e-mail address. Add one to the customer, or type the address.");
  if (!EMAIL.test(address) || address.length > 200) throw new DocumentEmailError("Enter one valid e-mail address.");
  if (!config) throw new DocumentEmailError("E-mail is not set up on this server (SMTP settings), so nothing can be sent.", 409);
  const now = new Date();
  const row = await prisma.billingDocumentEmail.create({ data: { organizationId: actor.organizationId, customerId: entry.customerId, ledgerEntryId: entry.id, trigger: "MANUAL", toAddress: address, requestedById: actor.id, lastTriedAt: now } });
  const number = docNumber(kind, entry.docNumber, readDocumentSettings(entry.organization.settings)) ?? `${kind.toLowerCase()} #${entry.id}`;
  await prisma.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "BILLING_DOCUMENT_EMAILED", entityType: "Customer", entityId: entry.customerId,
    details: { label: `${kind === "RECEIPT" ? "Receipt" : "Invoice"} ${number} e-mailed to ${address}`, ledgerEntryId: entry.id.toString() } } });
  const done = await deliver(row.id, config, send);
  return { id: done.id.toString(), status: done.status, lastError: done.lastError, toAddress: done.toAddress };
}
