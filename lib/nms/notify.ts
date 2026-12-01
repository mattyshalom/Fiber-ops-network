import type { Prisma } from "@prisma/client";
import { mailTransport, sendMail, smtpConfig } from "@/lib/mailer";
import { metaWhatsAppConfig, sendWhatsApp, twilioWhatsAppConfig, type WhatsAppProviderConfig } from "@/lib/incident-sla-notifications";
import { SEVERITY_RANK, type Severity } from "@/lib/nms/alarm-rules";
import { inQuietHours, renderAlarmMessage, renderBatchMessage, type MessageAlarm, type NoticeKind, type RenderedMessage } from "@/lib/nms/messages";
import { sendTelegramMessage, telegramConfig, type InlineButton } from "@/lib/nms/telegram";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * NMS notifications (docs/p7-nms.md §17).
 *
 * planNotifications: from the alarms and each organization's rules, write the
 *   messages that should exist into the NmsNotification outbox. The outbox has
 *   a unique key per alarm occurrence, kind, channel and address, so planning
 *   can run every few seconds and never duplicates a message.
 *   - OPENED: level-1 recipients of every rule the alarm's severity meets.
 *   - ESCALATED: level-2 recipients, once the alarm has stayed unacknowledged
 *     for the rule's escalateAfterMinutes.
 *   - CLEARED: everyone who was told about the problem, when it ends by itself.
 *   Held-back alarms (maintenance, upstream down) are not planned; when they
 *   surface they are planned like new ones.
 * deliverNotifications: send what is due, with retries (1, 5, 15 min, then
 *   FAILED) and one combined message when several are due for one address.
 */

export type ChannelName = "EMAIL" | "TELEGRAM" | "WHATSAPP";
export type OutgoingMessage = RenderedMessage & { alarmId: string | null; ackable: boolean };
export type ChannelSenders = Partial<Record<ChannelName, (address: string, message: OutgoingMessage) => Promise<void>>>;

const RECOVERY_TYPES = ["DEVICE_DOWN", "DEVICE_DEGRADED", "INTERFACE_DOWN", "HIGH_UTILIZATION", "HIGH_CPU", "HIGH_MEMORY", "INTERFACE_ERRORS", "HIGH_TEMPERATURE", "LOW_LIGHT", "LOW_DISK", "PON_LOS", "PON_POWER", "PACKET_LOSS", "HIGH_LATENCY", "IP_CONFLICT", "IP_POOL_FULL"];
const PLAN_WINDOW_MS = 24 * 3_600_000;
const RETRY_MINUTES = [1, 5, 15];
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
const BATCH_OVER = 3;

/** WhatsApp for monitoring alerts uses its own approved template (variables {{1}}–{{3}}). */
export function nmsWhatsAppConfig(env: Record<string, string | undefined> = process.env): WhatsAppProviderConfig | null {
  if (env.WHATSAPP_PROVIDER?.trim().toLowerCase() === "meta") {
    const meta = metaWhatsAppConfig({ ...env, META_WHATSAPP_TEMPLATE_NAME: env.NMS_WHATSAPP_TEMPLATE_NAME });
    return meta ? { provider: "meta", meta } : null;
  }
  const twilio = twilioWhatsAppConfig({ ...env, TWILIO_WHATSAPP_CONTENT_SID: env.NMS_WHATSAPP_CONTENT_SID });
  return twilio ? { provider: "twilio", twilio } : null;
}

/** The real senders for whichever channels this deployment has configured. */
export function configuredSenders(env: Record<string, string | undefined> = process.env): ChannelSenders {
  const senders: ChannelSenders = {};
  const smtp = smtpConfig(env);
  if (smtp) senders.EMAIL = (to, m) => sendMail(smtp, { to, subject: m.subject, text: m.text, html: m.html }, mailTransport(smtp));
  const telegram = telegramConfig(env);
  if (telegram) {
    senders.TELEGRAM = async (chatId, m) => {
      const buttons: InlineButton[] = m.ackable && m.alarmId ? [{ text: "✔ Acknowledge", callback_data: `ack:${m.alarmId}` }] : [];
      await sendTelegramMessage(telegram, chatId, m.telegramHtml, buttons);
    };
  }
  const whatsapp = nmsWhatsAppConfig(env);
  if (whatsapp) senders.WHATSAPP = (phone, m) => sendWhatsApp(whatsapp, phone, m.whatsapp);
  return senders;
}

export function channelStatus(env: Record<string, string | undefined> = process.env) {
  const smtp = smtpConfig(env);
  const wa = nmsWhatsAppConfig(env);
  return {
    email: { configured: !!smtp, from: smtp?.from ?? null },
    telegram: { configured: !!telegramConfig(env) },
    whatsapp: { configured: !!wa, provider: wa?.provider ?? null },
  };
}

type Delivery = Prisma.NmsNotificationCreateManyInput;
type RuleWithRecipients = Prisma.NmsAlertRuleGetPayload<{ include: { recipients: { include: { telegramChat: true; user: { select: { id: true; email: true; phoneNumber: true; whatsappOptIn: true; isActive: true; nmsAlertPreference: true } } } } } }>;
type Recipient = RuleWithRecipients["recipients"][number];

/** Every address a recipient is reached at, honouring their channels and quiet hours. */
function addressesFor(recipient: Recipient, severity: Severity, now: Date): Array<{ channel: ChannelName; address: string; userId: string | null; telegramChatId: string | null; quiet: boolean }> {
  if (recipient.telegramChat) return [{ channel: "TELEGRAM", address: recipient.telegramChat.chatId, userId: null, telegramChatId: recipient.telegramChat.id, quiet: false }];
  const user = recipient.user;
  if (!user || !user.isActive) return [];
  const prefs = user.nmsAlertPreference;
  const quiet = severity !== "CRITICAL" && !!prefs && inQuietHours(prefs.quietStart, prefs.quietEnd, prefs.timeZone, now);
  const out: ReturnType<typeof addressesFor> = [];
  if ((prefs?.email ?? true) && user.email) out.push({ channel: "EMAIL", address: user.email, userId: user.id, telegramChatId: null, quiet });
  if ((prefs?.telegram ?? true) && prefs?.telegramChatId) out.push({ channel: "TELEGRAM", address: prefs.telegramChatId, userId: user.id, telegramChatId: null, quiet });
  if (prefs?.whatsapp && user.phoneNumber && user.whatsappOptIn) out.push({ channel: "WHATSAPP", address: user.phoneNumber, userId: user.id, telegramChatId: null, quiet });
  return out;
}

export async function planNotifications(now = new Date(), organizationId?: string) {
  const rules = await prisma.nmsAlertRule.findMany({
    where: { enabled: true, organization: moduleWhere("monitoring"), ...(organizationId ? { organizationId } : {}) },
    include: { recipients: { include: { telegramChat: true, user: { select: { id: true, email: true, phoneNumber: true, whatsappOptIn: true, isActive: true, nmsAlertPreference: true } } } } },
  });
  const byOrg = new Map<string, RuleWithRecipients[]>();
  for (const rule of rules) byOrg.set(rule.organizationId, [...(byOrg.get(rule.organizationId) ?? []), rule]);

  let planned = 0;
  for (const [orgId, orgRules] of byOrg) {
    const since = new Date(now.getTime() - PLAN_WINDOW_MS);
    const [active, recovered] = await Promise.all([
      prisma.nmsAlarm.findMany({ where: { organizationId: orgId, state: { not: "CLEARED" }, suppressedReason: null, openedAt: { gte: since } }, select: { id: true, severity: true, state: true, occurrences: true, openedAt: true } }),
      prisma.nmsAlarm.findMany({ where: { organizationId: orgId, state: "CLEARED", clearedById: null, suppressedReason: null, clearedAt: { gte: new Date(now.getTime() - 3_600_000) }, type: { in: RECOVERY_TYPES } }, select: { id: true, severity: true, occurrences: true } }),
    ]);
    const rows: Delivery[] = [];
    const add = (alarm: { id: string; occurrences: number; severity: Severity }, rule: RuleWithRecipients, kind: NoticeKind, level: number) => {
      for (const recipient of rule.recipients.filter((r) => r.level === level)) {
        for (const a of addressesFor(recipient, alarm.severity, now)) {
          rows.push({
            organizationId: orgId, alarmId: alarm.id, ruleId: rule.id, kind, level, occurrence: alarm.occurrences,
            channel: a.channel, userId: a.userId, telegramChatId: a.telegramChatId, address: a.address,
            ...(a.quiet ? { status: "SKIPPED", lastError: "Quiet hours" } : {}),
          });
        }
      }
    };
    for (const alarm of active) {
      for (const rule of orgRules) {
        if (SEVERITY_RANK[alarm.severity] > SEVERITY_RANK[rule.minSeverity]) continue;
        add(alarm, rule, "OPENED", 1);
        if (rule.escalateAfterMinutes !== null && alarm.state === "OPEN" && now.getTime() - alarm.openedAt.getTime() >= rule.escalateAfterMinutes * 60_000) {
          add(alarm, rule, "ESCALATED", 2);
        }
      }
    }
    // Recovery goes to the addresses that were actually told about the problem.
    if (recovered.length) {
      const told = await prisma.nmsNotification.findMany({
        where: { alarmId: { in: recovered.map((a) => a.id) }, kind: { in: ["OPENED", "ESCALATED"] }, status: "SENT", rule: { notifyRecovery: true } },
        select: { alarmId: true, occurrence: true, channel: true, address: true, userId: true, telegramChatId: true, ruleId: true, level: true },
      });
      const occurrence = new Map(recovered.map((a) => [a.id, a.occurrences]));
      for (const t of told) {
        if (t.occurrence !== occurrence.get(t.alarmId)) continue;
        rows.push({ organizationId: orgId, alarmId: t.alarmId, ruleId: t.ruleId, kind: "CLEARED", level: t.level, occurrence: t.occurrence, channel: t.channel, address: t.address, userId: t.userId, telegramChatId: t.telegramChatId });
      }
    }
    // Due from the app's clock, not the database's: if the database container's clock runs ahead,
    // a message queued "now" would otherwise not be due yet when delivery runs right after.
    if (rows.length) planned += (await prisma.nmsNotification.createMany({ data: rows.map((r) => ({ ...r, nextAttemptAt: now })), skipDuplicates: true })).count;
  }
  return planned;
}

function toMessageAlarm(a: { id: string; severity: string; title: string; detail: string | null; type: string; openedAt: Date; clearedAt: Date | null; occurrences: number; deviceId: string; device: { name: string; siteAsset: { name: string } | null } }): MessageAlarm {
  return { id: a.id, severity: a.severity, title: a.title, detail: a.detail, type: a.type, openedAt: a.openedAt, clearedAt: a.clearedAt, occurrences: a.occurrences, deviceId: a.deviceId, deviceName: a.device.name, siteName: a.device.siteAsset?.name ?? null };
}

export async function deliverNotifications(senders: ChannelSenders, options: { now?: Date; appUrl?: string | null; timeZone?: string; limit?: number } = {}) {
  const now = options.now ?? new Date();
  const appUrl = options.appUrl ?? process.env.APP_URL?.trim() ?? null;
  const timeZone = options.timeZone ?? process.env.P5_TIME_ZONE?.trim() ?? "Africa/Lagos";

  // A channel configured since: give recent waiting messages another chance.
  const ready = (Object.keys(senders) as ChannelName[]).filter((c) => senders[c]);
  if (ready.length) {
    await prisma.nmsNotification.updateMany({ where: { status: "WAITING_CONFIGURATION", channel: { in: ready }, createdAt: { gte: new Date(now.getTime() - 3_600_000) } }, data: { status: "PENDING", nextAttemptAt: now } });
  }

  const due = await prisma.nmsNotification.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: now } },
    include: { alarm: { include: { device: { select: { name: true, siteAsset: { select: { name: true } } } } } }, rule: { select: { escalateAfterMinutes: true } } },
    orderBy: { createdAt: "asc" },
    take: options.limit ?? 200,
  });
  const result = { sent: 0, failed: 0, retrying: 0, waiting: 0 };
  const groups = new Map<string, typeof due>();
  for (const n of due) groups.set(`${n.channel}\u0000${n.address}`, [...(groups.get(`${n.channel}\u0000${n.address}`) ?? []), n]);

  for (const items of groups.values()) {
    const channel = items[0].channel as ChannelName;
    const send = senders[channel];
    const ids = items.map((i) => i.id);
    if (!send) {
      await prisma.nmsNotification.updateMany({ where: { id: { in: ids } }, data: { status: "WAITING_CONFIGURATION", lastError: `${channel.toLowerCase()} is not set up on this server.` } });
      result.waiting += items.length;
      continue;
    }
    // A few messages for one address go one by one; more become one combined message.
    const batches: Array<{ ids: string[]; message: OutgoingMessage }> = items.length > BATCH_OVER
      ? [{ ids, message: { ...renderBatchMessage(items.map((i) => ({ kind: i.kind as NoticeKind, alarm: toMessageAlarm(i.alarm) })), appUrl), alarmId: null, ackable: false } }]
      : items.map((i) => ({
        ids: [i.id],
        message: { ...renderAlarmMessage({ kind: i.kind as NoticeKind, alarm: toMessageAlarm(i.alarm), appUrl, timeZone, now, escalateAfterMinutes: i.rule?.escalateAfterMinutes }), alarmId: i.alarmId, ackable: i.kind !== "CLEARED" && i.alarm.state === "OPEN" },
      }));
    for (const batch of batches) {
      try {
        await send(items.find((i) => i.id === batch.ids[0])!.address, batch.message);
        await prisma.nmsNotification.updateMany({ where: { id: { in: batch.ids } }, data: { status: "SENT", sentAt: now, attempts: { increment: 1 }, lastError: null } });
        result.sent += batch.ids.length;
      } catch (error) {
        const attempts = Math.max(...items.filter((i) => batch.ids.includes(i.id)).map((i) => i.attempts)) + 1;
        const lastError = (error instanceof Error ? error.message : "Send failed.").slice(0, 500);
        if (attempts >= MAX_ATTEMPTS) {
          await prisma.nmsNotification.updateMany({ where: { id: { in: batch.ids } }, data: { status: "FAILED", attempts, lastError } });
          result.failed += batch.ids.length;
        } else {
          await prisma.nmsNotification.updateMany({ where: { id: { in: batch.ids } }, data: { attempts, lastError, nextAttemptAt: new Date(now.getTime() + RETRY_MINUTES[attempts - 1] * 60_000) } });
          result.retrying += batch.ids.length;
        }
      }
    }
  }
  return result;
}
