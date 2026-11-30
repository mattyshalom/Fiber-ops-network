import { addMonths, chargeFor, readBillingSettings, renewalCharge, TERMS } from "@/lib/billing/cycle";
import { docKindOf, docNumber, readDocumentSettings } from "@/lib/billing/documents";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { balanceOf } from "@/lib/billing/ledger";
import { loadPaystack } from "@/lib/billing/paystack";
import { customerBotLink } from "@/lib/billing/customer-telegram";
import { maskPhone, normalizePhone, readWhatsApp } from "@/lib/billing/whatsapp";
import { prisma } from "@/lib/prisma";

/** What the customer page shows (docs/p9-billing.md §17): only this customer's own data. */
export async function portalData(organizationId: string, customerId: string) {
  const [org, customer, balanceKobo, paystack] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true, settings: true } }),
    prisma.customer.findFirstOrThrow({
      where: { id: customerId, organizationId },
      select: { name: true, accountRef: true, email: true, phone: true, whatsappOptIn: true, telegramChatId: true, paystack: { select: { accountNumber: true, bankName: true, accountName: true } },
        subscriptions: { where: { status: { not: "TERMINATED" } }, orderBy: { createdAt: "asc" }, select: { id: true, username: true, accessType: true, status: true, paidUntil: true, graceDays: true, planId: true, pendingPlan: { select: { name: true } },
          termMonths: true, discountPercent: true, discountUntil: true,
          plan: { select: { name: true, downloadKbps: true, uploadKbps: true, priceKobo: true, vatPercent: true, vatInclusive: true } } } } },
    }),
    balanceOf(customerId),
    loadPaystack(organizationId),
  ]);
  const usernames = customer.subscriptions.map((s) => s.username).filter((u): u is string => !!u);
  const since = new Date(); since.setUTCMonth(since.getUTCMonth() - 5, 1); since.setUTCHours(0, 0, 0, 0);
  const [online, usage, entries, plans, renewals, sessions, outages, unread] = await Promise.all([
    usernames.length ? prisma.$queryRaw<Array<{ username: string; since: Date }>>`SELECT DISTINCT ON (username) username, acctstarttime AS since FROM radius.radacct WHERE username = ANY(${usernames}) AND acctstoptime IS NULL ORDER BY username, acctstarttime DESC` : [],
    usernames.length ? prisma.$queryRaw<Array<{ month: Date; down: bigint | null; up: bigint | null }>>`
      SELECT date_trunc('month', acctstarttime) AS month, sum(acctoutputoctets) AS down, sum(acctinputoctets) AS up
        FROM radius.radacct WHERE username = ANY(${usernames}) AND acctstarttime >= ${since} GROUP BY 1 ORDER BY 1 DESC` : [],
    prisma.ledgerEntry.findMany({ where: { customerId }, orderBy: { id: "desc" }, take: 24, select: { id: true, kind: true, amountKobo: true, description: true, createdAt: true, method: true, docNumber: true } }),
    prisma.billingPlan.findMany({ where: { organizationId, active: true }, orderBy: { priceKobo: "asc" }, select: { id: true, name: true, downloadKbps: true, uploadKbps: true, priceKobo: true, vatPercent: true, vatInclusive: true } }),
    prisma.ledgerEntry.findMany({ where: { customerId, kind: "RENEWAL", periodFrom: { not: null }, NOT: { description: { startsWith: "Upgrade" } } }, orderBy: { id: "desc" }, take: 10, select: { subscriptionId: true, periodFrom: true, periodTo: true } }),
    usernames.length ? prisma.$queryRaw<Array<{ start: Date | null; stop: Date | null; ip: string | null; down: bigint | null; up: bigint | null; cause: string | null; seconds: bigint | null }>>`SELECT acctstarttime AS start, acctstoptime AS stop, host(framedipaddress) AS ip, acctoutputoctets AS down, acctinputoctets AS up, acctterminatecause AS cause, acctsessiontime AS seconds FROM radius.radacct WHERE username = ANY(${usernames}) ORDER BY acctstarttime DESC NULLS LAST LIMIT 30` : [],
    prisma.incident.findMany({ where: { organizationId, status: { notIn: ["RESOLVED", "CLOSED"] }, customers: { some: { customerId } } }, orderBy: { createdAt: "desc" }, take: 3, select: { id: true, title: true, status: true, createdAt: true, category: true } }),
    prisma.supportTicket.findMany({ where: { customerId, status: { not: "CLOSED" } }, select: { staffLastAt: true, customerLastAt: true } }),
  ]);
  const onlineBy = new Map(online.map((o) => [o.username, o.since]));
  const billing = readBillingSettings(org.settings);
  const docs = readDocumentSettings(org.settings);
  const nowDate = new Date();
  const renewalOf = (s: (typeof customer.subscriptions)[number]) => renewalCharge(s.plan, s, billing, s.paidUntil && s.paidUntil > nowDate ? s.paidUntil : nowDate);
  // Installation progress (T9): connection requests for this customer that are not finished, and the latest finished one.
  const requests = await prisma.serviceRequest.findMany({ where: { organizationId, customerId, OR: [{ stage: { notIn: ["DONE", "LOST"] } }, { stage: "DONE", installedAt: { gt: new Date(Date.now() - 14 * 86_400_000) } }] },
    orderBy: { createdAt: "desc" }, take: 3, select: { id: true, stage: true, stageChangedAt: true, createdAt: true, surveyAt: true, surveyResult: true, installAt: true, installedAt: true, amountDueKobo: true, paidAt: true, paymentRequestedAt: true, address: true, plan: { select: { name: true } } } });
  const contact = (org.settings as { supportPhone?: string; supportEmail?: string } | null) ?? {};
  const phone = normalizePhone(customer.phone);
  const owedKobo = Math.max(0, customer.subscriptions.reduce((sum, s) => sum + renewalOf(s).amountKobo, 0) - balanceKobo);
  return {
    org: { name: org.name, supportPhone: contact.supportPhone ?? null, supportEmail: contact.supportEmail ?? null, canPayOnline: !!paystack.secretKey, whatsappAvailable: !!readWhatsApp(org.settings).provider, telegramLink: await customerBotLink() },
    customer: { name: customer.name, accountRef: customer.accountRef, email: customer.email, phoneMasked: phone ? maskPhone(phone) : null, whatsappOptIn: customer.whatsappOptIn, telegramConnected: !!customer.telegramChatId },
    balanceKobo, owedKobo,
    bankAccount: customer.paystack?.accountNumber ? customer.paystack : null,
    plans: plans.map((p) => ({ id: p.id, name: p.name, downloadKbps: p.downloadKbps, uploadKbps: p.uploadKbps, monthlyKobo: chargeFor(p) })),
    sessions: sessions.map((s) => ({ start: s.start?.toISOString() ?? null, stop: s.stop?.toISOString() ?? null, ip: s.ip, down: Number(s.down ?? 0), up: Number(s.up ?? 0), cause: s.cause, seconds: Number(s.seconds ?? 0) })),
    outages: outages.map((o) => ({ title: o.title, status: o.status, since: o.createdAt.toISOString(), category: o.category })),
    unreadReplies: unread.filter((u) => u.staffLastAt && u.staffLastAt > u.customerLastAt).length,
    services: customer.subscriptions.map((s) => ({
      id: s.id, plan: s.plan.name, downloadKbps: s.plan.downloadKbps, uploadKbps: s.plan.uploadKbps, monthlyKobo: chargeFor(s.plan), status: s.status,
      // T9: how often it is paid, what the next renewal costs, and the other terms on offer.
      termMonths: s.termMonths, renewalKobo: renewalOf(s).amountKobo, discountPercent: renewalOf(s).personalDiscount,
      terms: TERMS.map((months) => { const c = renewalCharge(s.plan, { ...s, termMonths: months }, billing, s.paidUntil && s.paidUntil > nowDate ? s.paidUntil : nowDate); return { months, amountKobo: c.amountKobo, termDiscount: c.termDiscount }; }),
      paidUntil: s.paidUntil?.toISOString() ?? null, graceDays: s.graceDays, login: s.username, planId: s.planId, pendingPlan: s.pendingPlan?.name ?? null,
      // The current period: from the last renewal that ends at paidUntil, else a calendar month before it.
      periodStart: (() => { const p = renewals.find((r) => r.subscriptionId === s.id && s.paidUntil && r.periodTo?.getTime() === s.paidUntil.getTime()); return (p?.periodFrom ?? (s.paidUntil ? addMonths(s.paidUntil, -1, rollupTimeZone()) : null))?.toISOString() ?? null; })(), online: s.username && onlineBy.get(s.username) ? onlineBy.get(s.username)!.toISOString() : null,
    })),
    usage: usage.map((u) => ({ month: u.month.toISOString(), down: Number(u.down ?? 0), up: Number(u.up ?? 0) })),
    entries: entries.map((e) => { const kind = docKindOf(e.kind); return { ...e, id: e.id.toString(), createdAt: e.createdAt.toISOString(), document: kind ? { kind, number: docNumber(kind, e.docNumber, docs) } : null }; }),
    installs: requests.map((r) => ({ id: r.id.toString(), stage: r.stage, since: r.stageChangedAt.toISOString(), requestedAt: r.createdAt.toISOString(), plan: r.plan?.name ?? null, address: r.address,
      surveyAt: r.surveyAt?.toISOString() ?? null, surveyResult: r.surveyResult, installAt: r.installAt?.toISOString() ?? null, installedAt: r.installedAt?.toISOString() ?? null,
      amountDueKobo: r.paymentRequestedAt && !r.paidAt ? r.amountDueKobo : null })),
  };
}
export type PortalData = Awaited<ReturnType<typeof portalData>>;
