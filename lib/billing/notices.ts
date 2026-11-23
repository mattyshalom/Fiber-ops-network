import { chargeFor } from "@/lib/billing/cycle";
import { naira } from "@/lib/billing/ledger";
import { sendMail, smtpConfig, type SmtpConfig } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";

/**
 * Customer messages (docs/p9-billing.md §4): due soon, grace, suspended,
 * restored, renewed. E-mail now (customers with an address, SMTP configured);
 * SMS is added in B5. Without a channel a notice is kept as NO_CHANNEL so staff
 * can see who was not told.
 */

const day = (d: Date | null) => (d ? d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: process.env.P5_TIME_ZONE || "Africa/Lagos" }) : "—");

export function noticeText(kind: string, v: { org: string; name: string; account: string; plan: string; amountKobo: number; paidUntil: Date | null; graceDays: number; balanceKobo: number }) {
  const sign = `\n\n${v.org}`;
  const ref = `Account ${v.account} · ${v.plan}`;
  switch (kind) {
    case "DUE_5D": case "DUE_1D": return { subject: `Your internet renews on ${day(v.paidUntil)}`, text: `Hello ${v.name},\n\nYour ${v.plan} subscription is paid up to ${day(v.paidUntil)}. To keep it running, please pay ${naira(Math.max(0, v.amountKobo - v.balanceKobo))} before then (renewal ${naira(v.amountKobo)}, wallet ${naira(v.balanceKobo)}).\n\n${ref}${sign}` };
    case "GRACE": return { subject: "Your internet subscription is due", text: `Hello ${v.name},\n\nYour ${v.plan} subscription was paid up to ${day(v.paidUntil)}. Your service continues for ${v.graceDays} more day${v.graceDays === 1 ? "" : "s"}; please pay ${naira(v.amountKobo)} to avoid a pause.\n\n${ref}${sign}` };
    case "SUSPENDED": return { subject: "Your internet service is paused", text: `Hello ${v.name},\n\nYour ${v.plan} service is paused because the subscription is unpaid. Pay ${naira(Math.max(0, v.amountKobo - v.balanceKobo))} and it comes back automatically within a minute.\n\n${ref}${sign}` };
    case "RESTORED": return { subject: "Your internet service is back on", text: `Hello ${v.name},\n\nThank you — your payment is in and your ${v.plan} service is running again, paid up to ${day(v.paidUntil)}.\n\n${ref}${sign}` };
    case "RENEWED": return { subject: `Receipt: ${v.plan} renewed to ${day(v.paidUntil)}`, text: `Hello ${v.name},\n\n${naira(v.amountKobo)} was taken from your wallet for ${v.plan}, now paid up to ${day(v.paidUntil)}. Wallet balance: ${naira(v.balanceKobo)}.\n\n${ref}${sign}` };
    default: return { subject: "About your internet service", text: `Hello ${v.name},\n\n${ref}${sign}` };
  }
}

export async function sendPendingNotices(limit = 50, config: SmtpConfig | null = smtpConfig(), send = sendMail) {
  const pending = await prisma.billingNotice.findMany({
    where: { status: "PENDING" }, take: limit, orderBy: { id: "asc" },
    include: { organization: { select: { name: true } }, customer: { select: { id: true, name: true, accountRef: true, email: true } }, subscription: { select: { paidUntil: true, graceDays: true, plan: { select: { name: true, priceKobo: true, vatPercent: true, vatInclusive: true } } } } },
  });
  let sent = 0;
  for (const n of pending) {
    if (!n.customer.email || !config) {
      await prisma.billingNotice.update({ where: { id: n.id }, data: { status: "NO_CHANNEL", lastError: !n.customer.email ? "No e-mail address (SMS comes with B5)" : "E-mail (SMTP) is not configured" } });
      continue;
    }
    const balance = (await prisma.ledgerEntry.aggregate({ where: { customerId: n.customer.id }, _sum: { amountKobo: true } }))._sum.amountKobo ?? 0;
    const message = noticeText(n.kind, { org: n.organization.name, name: n.customer.name, account: n.customer.accountRef, plan: n.subscription.plan.name, amountKobo: chargeFor(n.subscription.plan), paidUntil: n.subscription.paidUntil, graceDays: n.subscription.graceDays, balanceKobo: balance });
    try {
      await send(config, { to: n.customer.email, ...message });
      await prisma.billingNotice.update({ where: { id: n.id }, data: { status: "SENT", channel: "EMAIL", sentAt: new Date(), lastError: null } });
      sent += 1;
    } catch (error) {
      await prisma.billingNotice.update({ where: { id: n.id }, data: { status: "FAILED", channel: "EMAIL", lastError: error instanceof Error ? error.message.slice(0, 300) : "Failed" } });
    }
  }
  return { pending: pending.length, sent };
}
