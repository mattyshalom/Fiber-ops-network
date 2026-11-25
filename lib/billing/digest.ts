import { z } from "zod";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { localDay, localMonth, localTime, localYearMonth, readBillingSettings } from "@/lib/billing/cycle";
import { monthlyReport, type MonthlyReport } from "@/lib/billing/reports";
import { escapeTelegram, sendTelegramMessage, telegramConfig, type TelegramConfig } from "@/lib/nms/telegram";
import { rollupTimeZone } from "@/lib/nms/rollups";

/**
 * Daily billing summary on Telegram (docs/p9-billing.md §20): yesterday's money
 * in, renewals, suspensions and reconnections, where services stand now, and
 * what needs a person. Sent once a day by billing-worker to administrators who
 * connected Telegram and to the Telegram groups chosen.
 */

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const digestSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Local time (organization time zone) the summary is sent at. */
  at: z.string().regex(HHMM, "Use a time like 08:00.").default("08:00"),
  /** Administrators who connected Telegram (Network monitoring → Alerts → My alerts). */
  toAdmins: z.boolean().default(true),
  /** Linked Telegram groups (NmsTelegramChat ids). */
  groupIds: z.array(z.string().uuid()).max(20).default([]),
  /** On the 1st, also last month's revenue summary (docs/p9-billing.md §22). */
  monthly: z.boolean().default(true),
});
export type DigestSettings = z.infer<typeof digestSettingsSchema>;

export function readDigestSettings(settings: unknown): DigestSettings {
  const parsed = digestSettingsSchema.safeParse((settings as { billingDigest?: unknown } | null)?.billingDigest ?? {});
  return parsed.success ? parsed.data : digestSettingsSchema.parse({});
}

export type DigestData = {
  orgName: string;
  day: string;
  live: boolean;
  payments: { count: number; kobo: number; paystackCount: number; paystackKobo: number };
  renewals: { count: number; kobo: number };
  suspended: number;
  reconnected: number;
  intoGrace: number;
  now: { live: number; grace: number; suspended: number; dueSoon: number };
  /** Latest dry run's "would" figures (dry run only). */
  dryRun: { renew: number; suspend: number; blocked: number } | null;
  attention: { breakerTrips: number; routerFailures: number; unmatchedPayments: number; ticketsNeedReply: number };
};

const naira = (kobo: number) => `₦${(Math.abs(kobo) / 100).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The message, Telegram HTML. Pure. */
export function renderDigest(d: DigestData, appUrl: string | null) {
  const lines: string[] = [];
  lines.push(`<b>Billing summary · ${escapeTelegram(d.day)}</b>`);
  lines.push(`${escapeTelegram(d.orgName)} · ${d.live ? "live" : "<b>dry run</b> (nothing charged or suspended)"}`);
  lines.push("");
  lines.push(`💰 <b>${naira(d.payments.kobo)}</b> received in ${plural(d.payments.count, "payment")}${d.payments.count ? ` (Paystack ${naira(d.payments.paystackKobo)}, office ${naira(d.payments.kobo - d.payments.paystackKobo)})` : ""}`);
  lines.push(`🔁 ${plural(d.renewals.count, "renewal")}${d.renewals.count ? ` · ${naira(d.renewals.kobo)}` : ""}`);
  lines.push(`⛔ ${d.suspended} suspended · ✅ ${d.reconnected} reconnected · ⏳ ${d.intoGrace} into grace`);
  lines.push("");
  lines.push(`<b>Now</b>: ${d.now.live} live, ${d.now.grace} in grace, ${d.now.suspended} suspended · ${d.now.dueSoon} due in the next 2 days`);
  if (d.dryRun) lines.push(`<b>Latest dry run would</b>: renew ${d.dryRun.renew}, suspend ${d.dryRun.suspend}${d.dryRun.blocked ? ` (+${d.dryRun.blocked} held by the breaker)` : ""}`);
  const a = d.attention;
  const needs = [
    a.breakerTrips ? `⚠️ circuit breaker stopped suspensions ${plural(a.breakerTrips, "time")}` : null,
    a.routerFailures ? `⚠️ ${plural(a.routerFailures, "router action")} failed` : null,
    a.unmatchedPayments ? `⚠️ ${plural(a.unmatchedPayments, "Paystack payment")} not matched to a customer` : null,
    a.ticketsNeedReply ? `💬 ${plural(a.ticketsNeedReply, "support request")} waiting for a reply` : null,
  ].filter(Boolean) as string[];
  lines.push("");
  lines.push(needs.length ? `<b>Needs attention</b>\n${needs.join("\n")}` : "Nothing needs attention.");
  if (appUrl) lines.push(`\n<a href="${escapeTelegram(appUrl.replace(/\/$/, ""))}/?open=billing">Open Subscribers</a>`);
  return lines.join("\n");
}

/** Figures for the local day before `now` (or `now`'s own day so far when `today`). */
export async function buildDigest(organizationId: string, now = new Date(), options: { today?: boolean } = {}): Promise<DigestData> {
  const tz = rollupTimeZone();
  const day = localDay(now, tz, options.today ? 0 : -1);
  const from = day.start;
  const to = options.today ? now : localDay(now, tz, 0).start;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true, settings: true } });
  const live = readBillingSettings(org.settings).mode === "LIVE";
  const inDay = { gte: from, lt: to };
  const [payments, paystack, renewals, events, statusNow, dueSoon, runs, failures, unmatched, tickets] = await Promise.all([
    prisma.ledgerEntry.aggregate({ where: { organizationId, kind: "PAYMENT", createdAt: inDay }, _count: true, _sum: { amountKobo: true } }),
    prisma.ledgerEntry.aggregate({ where: { organizationId, kind: "PAYMENT", method: "PAYSTACK", createdAt: inDay }, _count: true, _sum: { amountKobo: true } }),
    prisma.ledgerEntry.aggregate({ where: { organizationId, kind: "RENEWAL", createdAt: inDay }, _count: true, _sum: { amountKobo: true } }),
    prisma.subscriptionEvent.findMany({ where: { organizationId, kind: "STATUS", at: inDay }, select: { fromStatus: true, toStatus: true } }),
    prisma.subscription.groupBy({ by: ["status"], where: { organizationId }, _count: true }),
    prisma.subscription.count({ where: { organizationId, status: { in: ["ACTIVE", "GRACE"] }, paidUntil: { gte: now, lt: new Date(now.getTime() + 2 * 86_400_000) } } }),
    prisma.billingRun.findMany({ where: { organizationId, startedAt: inDay }, orderBy: { startedAt: "desc" }, select: { mode: true, tripped: true, summary: true } }),
    prisma.radiusAction.count({ where: { organizationId, status: "FAILED", createdAt: inDay } }),
    prisma.paystackTransaction.count({ where: { organizationId, status: "UNMATCHED" } }),
    prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM "SupportTicket" WHERE "organizationId" = ${organizationId}::uuid AND status NOT IN ('RESOLVED', 'CLOSED') AND ("staffLastAt" IS NULL OR "staffLastAt" < "customerLastAt")`,
  ]);
  const byStatus = Object.fromEntries(statusNow.map((s) => [s.status, s._count]));
  const latestDry = !live ? runs.find((r) => r.mode === "DRY_RUN") : undefined;
  const s = (latestDry?.summary ?? {}) as Record<string, number>;
  return {
    orgName: org.name,
    day: day.date,
    live,
    payments: { count: payments._count, kobo: payments._sum.amountKobo ?? 0, paystackCount: paystack._count, paystackKobo: paystack._sum.amountKobo ?? 0 },
    renewals: { count: renewals._count, kobo: Math.abs(renewals._sum.amountKobo ?? 0) },
    suspended: events.filter((e) => e.toStatus === "SUSPENDED").length,
    reconnected: events.filter((e) => e.fromStatus === "SUSPENDED" && (e.toStatus === "ACTIVE" || e.toStatus === "GRACE")).length,
    intoGrace: events.filter((e) => e.toStatus === "GRACE").length,
    now: { live: byStatus.ACTIVE ?? 0, grace: byStatus.GRACE ?? 0, suspended: byStatus.SUSPENDED ?? 0, dueSoon },
    dryRun: live ? null : { renew: s.RENEW ?? 0, suspend: s.SUSPEND ?? 0, blocked: s.BLOCKED ?? 0 },
    attention: { breakerTrips: runs.filter((r) => r.tripped && r.mode === "LIVE").length, routerFailures: failures, unmatchedPayments: unmatched, ticketsNeedReply: Number(tickets[0]?.n ?? 0) },
  };
}

/** Last month's summary, Telegram HTML. Pure. */
export function renderMonthly(r: MonthlyReport, orgName: string, appUrl: string | null) {
  const rate = r.collectionRate === null ? "—" : `${Math.round(r.collectionRate * 100)} %`;
  const prev = r.trend.at(-2);
  const change = prev && prev.receivedKobo ? Math.round(((r.received.kobo - prev.receivedKobo) / prev.receivedKobo) * 100) : null;
  const top = r.byPlan.slice(0, 3).map((p) => `${escapeTelegram(p.plan)} ${naira(p.kobo)}`).join(" · ");
  const lines = [
    `<b>Revenue · ${escapeTelegram(r.month)}</b>`,
    `${escapeTelegram(orgName)}${r.live ? "" : " · <b>dry run</b>"}`,
    "",
    `💰 Received <b>${naira(r.received.kobo)}</b>${change === null ? "" : ` (${change >= 0 ? "+" : ""}${change} % on the month before)`}`,
    `🧾 Billed ${naira(r.billed.kobo)} in ${plural(r.billed.count, "renewal")} · collected ${rate}`,
    r.arpuKobo === null ? null : `👤 Average per service ${naira(r.arpuKobo)}`,
    `➕ ${r.subscribers.added} new · ➖ ${r.subscribers.terminated} terminated · ⛔ ${r.subscribers.suspended} suspensions · ✅ ${r.subscribers.reconnected} reconnected`,
    `Now: ${r.subscribers.live} live, ${r.subscribers.grace} in grace, ${r.subscribers.suspendedNow} suspended`,
    r.owed.customers ? `⚠️ ${plural(r.owed.customers, "customer")} not live owe ${naira(r.owed.kobo)}` : null,
    top ? `Top plans: ${top}` : null,
    appUrl ? `\n<a href="${escapeTelegram(appUrl.replace(/\/$/, ""))}/?open=billing">Open the report</a>` : null,
  ];
  return lines.filter((l) => l !== null).join("\n");
}

/** Telegram chat ids the summary goes to. */
export async function digestRecipients(organizationId: string, settings: DigestSettings) {
  const [admins, groups] = await Promise.all([
    settings.toAdmins
      ? prisma.nmsAlertPreference.findMany({ where: { organizationId, telegram: true, telegramChatId: { not: null }, user: { role: { in: ["ORG_ADMIN", "PLATFORM_ADMIN"] }, isActive: true } }, select: { telegramChatId: true } })
      : Promise.resolve([]),
    settings.groupIds.length ? prisma.nmsTelegramChat.findMany({ where: { organizationId, id: { in: settings.groupIds } }, select: { chatId: true } }) : Promise.resolve([]),
  ]);
  return [...new Set([...admins.map((a) => a.telegramChatId!), ...groups.map((g) => g.chatId)])];
}

type Sender = (chatId: string, html: string) => Promise<unknown>;
const telegramSender = (config: TelegramConfig): Sender => (chatId, html) => sendTelegramMessage(config, chatId, html);

/** Send one organization's summary now. Returns how many chats received it. */
export async function sendDigest(organizationId: string, options: { now?: Date; today?: boolean; send?: Sender; appUrl?: string | null } = {}) {
  const config = telegramConfig();
  const send = options.send ?? (config ? telegramSender(config) : null);
  if (!send) return { sent: 0, failed: 0, recipients: 0, error: "The Telegram bot is not set up (TELEGRAM_BOT_TOKEN)." };
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const recipients = await digestRecipients(organizationId, readDigestSettings(org.settings));
  if (!recipients.length) return { sent: 0, failed: 0, recipients: 0, error: "Nobody to send to: no administrator has connected Telegram and no group is chosen." };
  const html = renderDigest(await buildDigest(organizationId, options.now, { today: options.today }), options.appUrl ?? process.env.APP_URL?.trim() ?? null);
  let sent = 0; let failed = 0;
  for (const chatId of recipients) {
    try { await send(chatId, html); sent++; } catch (error) { failed++; console.error("[billing] summary to a Telegram chat failed:", error instanceof Error ? error.message : error); }
  }
  return { sent, failed, recipients: recipients.length, error: failed && !sent ? "Telegram refused every message." : null };
}

/** Send last month's (or any month's) revenue summary to the summary's recipients. */
export async function sendMonthly(organizationId: string, year: number, month: number, options: { send?: Sender; appUrl?: string | null } = {}) {
  const config = telegramConfig();
  const send = options.send ?? (config ? telegramSender(config) : null);
  if (!send) return { sent: 0, error: "The Telegram bot is not set up (TELEGRAM_BOT_TOKEN)." };
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true, settings: true } });
  const recipients = await digestRecipients(organizationId, readDigestSettings(org.settings));
  if (!recipients.length) return { sent: 0, error: "Nobody to send to." };
  const html = renderMonthly(await monthlyReport(organizationId, year, month), org.name, options.appUrl ?? process.env.APP_URL?.trim() ?? null);
  let sent = 0;
  for (const chatId of recipients) { try { await send(chatId, html); sent++; } catch (error) { console.error("[billing] monthly summary to a Telegram chat failed:", error instanceof Error ? error.message : error); } }
  return { sent, error: sent ? null : "Telegram refused every message." };
}

/**
 * Called by billing-worker every cycle: sends each organization's summary once a
 * day, at or after its time. The day is claimed in NmsWorkerState first, so two
 * workers never send it twice.
 */
export async function sendDueDigests(now = new Date(), send?: Sender) {
  if (!send && !telegramConfig()) return [];
  const tz = rollupTimeZone();
  const today = localDay(now, tz).date;
  const time = localTime(now, tz);
  const orgs = await prisma.organization.findMany({ where: moduleWhere("subscribers"), select: { id: true, settings: true } });
  const results: Array<{ organizationId: string; sent: number; error: string | null; monthly?: boolean }> = [];
  for (const org of orgs) {
    const s = readDigestSettings(org.settings);
    if (!s.enabled || time < s.at) continue;
    const key = `billing.digest.${org.id}`;
    const claimed = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${today}, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < EXCLUDED.value`;
    if (!claimed) continue;
    // One organization's failure must not stop the others' summaries.
    const r = await sendDigest(org.id, { now, send }).catch((e: unknown) => ({ sent: 0, failed: 0, recipients: 0, error: e instanceof Error ? e.message : "failed" }));
    results.push({ organizationId: org.id, sent: r.sent, error: r.error });
  }
  // On the 1st (local), after the daily time: last month's revenue, once.
  if (localDay(now, tz).date.endsWith("-01")) {
    const { year, month } = localYearMonth(now, tz);
    const last = localMonth(year, month - 1, tz);
    for (const org of orgs) {
      const s = readDigestSettings(org.settings);
      if (!s.enabled || !s.monthly || time < s.at) continue;
      const key = `billing.monthly.${org.id}`;
      const claimed = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${last.label}, now())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < EXCLUDED.value`;
      if (!claimed) continue;
      const r = await sendMonthly(org.id, last.year, last.month, { send }).catch((e: unknown) => ({ sent: 0, error: e instanceof Error ? e.message : "failed" }));
      results.push({ organizationId: org.id, sent: r.sent, error: r.error, monthly: true } as (typeof results)[number]);
    }
  }
  return results;
}
