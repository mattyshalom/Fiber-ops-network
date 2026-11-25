import { chargeFor } from "@/lib/billing/cycle";
import { naira } from "@/lib/billing/ledger";
import { customerTelegramReady, sendCustomerTelegram, telegramFromText } from "@/lib/billing/customer-telegram";
import { canSend, normalizePhone, readWhatsApp, sendTemplate, type TemplateKind } from "@/lib/billing/whatsapp";
import { sendMail, smtpConfig, type SmtpConfig } from "@/lib/mailer";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Customer messages (docs/p9-billing.md §4, §17): due soon, grace, suspended,
 * back on, receipt. WhatsApp first (customers who agreed to it, organization's
 * approved templates), then e-mail; without either a notice is kept as
 * NO_CHANNEL with the reason, so staff can see who was not told.
 */

const day = (d: Date | null) => (d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: process.env.P5_TIME_ZONE || "Africa/Lagos" }) : "—");
const TEMPLATE_FOR: Record<string, TemplateKind> = { DUE_5D: "reminder", DUE_1D: "reminder", GRACE: "reminder", SUSPENDED: "suspended", RESTORED: "receipt", RENEWED: "receipt" };

type Values = { org: string; name: string; account: string; plan: string; amountKobo: number; paidUntil: Date | null; graceDays: number; balanceKobo: number; howToPay: string };

export function noticeText(kind: string, v: Values) {
  const sign = `\n\n${v.org}`;
  const ref = `Account ${v.account} · ${v.plan}`;
  const owe = naira(Math.max(0, v.amountKobo - v.balanceKobo));
  const pay = v.howToPay ? `\n\nHow to pay: ${v.howToPay}` : "";
  switch (kind) {
    case "DUE_5D": case "DUE_1D": return { subject: `Your internet renews on ${day(v.paidUntil)}`, text: `Hello ${v.name},\n\nYour ${v.plan} subscription is paid up to ${day(v.paidUntil)}. To keep it running, please pay ${owe} before then (renewal ${naira(v.amountKobo)}, wallet ${naira(v.balanceKobo)}).${pay}\n\n${ref}${sign}` };
    case "GRACE": return { subject: "Your internet subscription is due", text: `Hello ${v.name},\n\nYour ${v.plan} subscription was paid up to ${day(v.paidUntil)}. Your service continues for ${v.graceDays} more day${v.graceDays === 1 ? "" : "s"}; please pay ${owe} to avoid a pause.${pay}\n\n${ref}${sign}` };
    case "SUSPENDED": return { subject: "Your internet service is paused", text: `Hello ${v.name},\n\nYour ${v.plan} service is paused because the subscription is unpaid. Pay ${owe} and it comes back automatically within a minute.${pay}\n\n${ref}${sign}` };
    case "RESTORED": return { subject: "Your internet service is back on", text: `Hello ${v.name},\n\nThank you — your payment is in and your ${v.plan} service is running again, paid up to ${day(v.paidUntil)}.\n\n${ref}${sign}` };
    case "RENEWED": return { subject: `Receipt: ${v.plan} renewed to ${day(v.paidUntil)}`, text: `Hello ${v.name},\n\n${naira(v.amountKobo)} was taken from your wallet for ${v.plan}, now paid up to ${day(v.paidUntil)}. Wallet balance: ${naira(v.balanceKobo)}.\n\n${ref}${sign}` };
    default: return { subject: "About your internet service", text: `Hello ${v.name},\n\n${ref}${sign}` };
  }
}

/** Template variables, in the order documented in lib/billing/whatsapp.ts. */
export function whatsappVariables(kind: string, v: Values): string[] {
  const owe = naira(Math.max(0, v.amountKobo - v.balanceKobo));
  const first = v.name.split(/\s+/)[0] || v.name;
  if (TEMPLATE_FOR[kind] === "reminder") return [first, v.plan, day(v.paidUntil), owe, v.howToPay || "contact us"];
  if (TEMPLATE_FOR[kind] === "suspended") return [first, v.plan, owe, v.howToPay || "contact us"];
  return [first, naira(v.amountKobo), v.plan, day(v.paidUntil), naira(v.balanceKobo)];
}

/** How to pay, in one line: their own account number, and their page. */
export function howToPay(organizationId: string, account: { accountNumber: string | null; bankName: string | null } | null, appUrl = process.env.APP_URL?.trim()) {
  const parts = [];
  if (account?.accountNumber) parts.push(`transfer to ${account.accountNumber} (${account.bankName ?? "bank"})`);
  if (appUrl) parts.push(`${appUrl.replace(/\/$/, "")}/my/${organizationId}`);
  return parts.join(" or ");
}

export async function sendPendingNotices(limit = 50, config: SmtpConfig | null = smtpConfig(), send = sendMail, fetcher: typeof fetch = fetch, telegram: ((chatId: string, html: string) => Promise<unknown>) | null = customerTelegramReady() ? sendCustomerTelegram : null, organizationId?: string) {
  const pending = await prisma.billingNotice.findMany({
    // organizationId: one organization only (tests, a run for one ISP); otherwise all.
    where: { status: "PENDING", organization: moduleWhere("subscribers"), ...(organizationId ? { organizationId } : {}) }, take: limit, orderBy: { id: "asc" },
    include: { organization: { select: { id: true, name: true, settings: true } }, customer: { select: { id: true, name: true, accountRef: true, email: true, phone: true, whatsappOptIn: true, telegramChatId: true, paystack: { select: { accountNumber: true, bankName: true } } } },
      subscription: { select: { paidUntil: true, graceDays: true, plan: { select: { name: true, priceKobo: true, vatPercent: true, vatInclusive: true } } } } },
  });
  let sent = 0;
  for (const n of pending) {
    const balance = (await prisma.ledgerEntry.aggregate({ where: { customerId: n.customer.id }, _sum: { amountKobo: true } }))._sum.amountKobo ?? 0;
    const values: Values = { org: n.organization.name, name: n.customer.name, account: n.customer.accountRef, plan: n.subscription.plan.name, amountKobo: chargeFor(n.subscription.plan),
      paidUntil: n.subscription.paidUntil, graceDays: n.subscription.graceDays, balanceKobo: balance, howToPay: howToPay(n.organization.id, n.customer.paystack) };
    const whatsapp = readWhatsApp(n.organization.settings);
    const phone = normalizePhone(n.customer.phone);
    const template = TEMPLATE_FOR[n.kind];
    const reasons: string[] = [];
    if (template && n.customer.whatsappOptIn && phone && canSend(whatsapp, template)) {
      try {
        await sendTemplate(whatsapp, template, phone, whatsappVariables(n.kind, values), fetcher);
        await prisma.billingNotice.update({ where: { id: n.id }, data: { status: "SENT", channel: "WHATSAPP", sentAt: new Date(), lastError: null } });
        sent += 1; continue;
      } catch (error) { reasons.push(error instanceof Error ? error.message.slice(0, 200) : "WhatsApp failed"); }
    } else {
      reasons.push(!n.customer.whatsappOptIn ? "no WhatsApp consent" : !phone ? "no valid phone number" : !canSend(whatsapp, template) ? "WhatsApp not set up" : "no template");
    }
    // Telegram: free, connected by the customer themselves.
    if (n.customer.telegramChatId && telegram) {
      try {
        const m = noticeText(n.kind, values);
        await telegram(n.customer.telegramChatId, telegramFromText(m.subject, m.text));
        await prisma.billingNotice.update({ where: { id: n.id }, data: { status: "SENT", channel: "TELEGRAM", sentAt: new Date(), lastError: null } });
        sent += 1; continue;
      } catch (error) { reasons.push(`Telegram: ${error instanceof Error ? error.message.slice(0, 150) : "failed"}`); }
    } else reasons.push(n.customer.telegramChatId ? "Telegram not set up" : "not on Telegram");
    if (n.customer.email && config) {
      try {
        await send(config, { to: n.customer.email, ...noticeText(n.kind, values) });
        await prisma.billingNotice.update({ where: { id: n.id }, data: { status: "SENT", channel: "EMAIL", sentAt: new Date(), lastError: reasons.length ? `Skipped: ${reasons.join("; ")}` : null } });
        sent += 1; continue;
      } catch (error) {
        await prisma.billingNotice.update({ where: { id: n.id }, data: { status: "FAILED", channel: "EMAIL", lastError: error instanceof Error ? error.message.slice(0, 300) : "Failed" } });
        continue;
      }
    }
    reasons.push(!n.customer.email ? "no e-mail address" : "e-mail (SMTP) not configured");
    await prisma.billingNotice.update({ where: { id: n.id }, data: { status: reasons.some((r) => r.startsWith("WhatsApp (Meta) refused") || r.includes("delivery failed")) ? "FAILED" : "NO_CHANNEL", lastError: reasons.join("; ").slice(0, 300) } });
  }
  return { pending: pending.length, sent };
}
