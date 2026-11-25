import { connectionCheck } from "@/lib/billing/connection-check";
import { askForContact, linkCustomerChat, replyAndClearKeyboard, unlinkCustomerChat } from "@/lib/billing/customer-telegram";
import { flags } from "@/lib/feature-flags";
import { hasModule } from "@/lib/modules";
import { AlarmActionError, alarmAction } from "@/lib/nms/alarms";
import { publish } from "@/lib/nms/live";
import { callTelegram, escapeTelegram, getUpdates, sendTelegramMessage, type TelegramConfig, type TelegramUpdate } from "@/lib/nms/telegram";
import { prisma } from "@/lib/prisma";
import { canOperateNms } from "@/lib/roles";

/**
 * What the bot does with messages sent to it (read by the notifier worker):
 *   /start <code>  in a private chat: links that person's Telegram to FiberOps.
 *   /link <code>   in a group: links the group (e.g. the NOC group) as an alert target.
 *   /alarms        lists the organization's active alarms.
 *   ✔ Acknowledge  button under an alert: acknowledges it as the linked person
 *                  (NOC engineers and administrators only).
 * Codes are made in FiberOps (Network monitoring → Alerts), are single-use and
 * expire after 15 minutes.
 *
 * Customers (docs/p9-billing.md §23): /start (or /start c from their page) asks
 * them to share their phone number; the shared contact links every account with
 * that number; /stop disconnects.
 */

const OFFSET_KEY = "telegram.offset";
const HELP = "This is the FiberOps monitoring bot.\n• To get alerts here, open FiberOps → Network monitoring → Alerts → Connect Telegram.\n• /alarms lists active alarms.";

export function parseCommand(text: string | undefined) {
  const match = text?.trim().match(/^\/([a-z]+)(?:@\w+)?(?:\s+(\S+))?/i);
  return match ? { command: match[1].toLowerCase(), argument: match[2] ?? null } : null;
}

async function reply(config: TelegramConfig, chatId: number | string, html: string) {
  await sendTelegramMessage(config, String(chatId), html).catch(() => {});
}

async function claimCode(code: string, purpose: "USER" | "GROUP", now: Date) {
  const row = await prisma.nmsLinkCode.findUnique({ where: { code: code.toUpperCase() } });
  if (!row || row.purpose !== purpose || row.usedAt || row.expiresAt < now) return null;
  const claimed = await prisma.nmsLinkCode.updateMany({ where: { code: row.code, usedAt: null }, data: { usedAt: now } });
  return claimed.count ? row : null;
}

/** The organization a chat belongs to: a linked group, or a person's private chat. */
async function organizationForChat(chatId: string) {
  const group = await prisma.nmsTelegramChat.findFirst({ where: { chatId }, select: { organizationId: true } });
  if (group) return group.organizationId;
  const person = await prisma.nmsAlertPreference.findFirst({ where: { telegramChatId: chatId }, select: { organizationId: true } });
  return person?.organizationId ?? null;
}

export async function handleUpdate(config: TelegramConfig, update: TelegramUpdate, now = new Date()) {
  if (update.callback_query) {
    const query = update.callback_query;
    const answer = (text: string) => callTelegram(config, "answerCallbackQuery", { callback_query_id: query.id, text, show_alert: false }).catch(() => {});
    const alarmId = query.data?.match(/^ack:([0-9a-f-]{36})$/i)?.[1];
    if (!alarmId) return answer("Unknown action.");
    // A person's Telegram user id is also their private chat id with the bot.
    const prefs = await prisma.nmsAlertPreference.findFirst({ where: { telegramChatId: String(query.from.id) }, include: { user: { select: { id: true, role: true, isActive: true, displayName: true } } } });
    if (!prefs?.user.isActive) return answer("Link your Telegram to FiberOps first (Network monitoring → Alerts).");
    if (!canOperateNms(prefs.user.role)) return answer("Only NOC engineers and administrators can acknowledge alarms.");
    try {
      const alarm = await alarmAction({ organizationId: prefs.organizationId, alarmId, actorId: prefs.user.id, action: "acknowledge", note: "Acknowledged from Telegram." });
      await publish([prefs.organizationId], "alarm");
      await answer(`Acknowledged: ${alarm.title}`);
      if (query.message) await reply(config, query.message.chat.id, `✔ <b>${escapeTelegram(prefs.user.displayName)}</b> acknowledged: ${escapeTelegram(alarm.title)}`);
    } catch (error) {
      await answer(error instanceof AlarmActionError ? error.message : "Could not acknowledge.");
    }
    return;
  }

  const message = update.message;
  // A customer shares their phone number: link their account(s). Only their own number counts.
  if (message?.contact && message.chat.type === "private" && flags.billing) {
    const chatId = String(message.chat.id);
    if (!message.from || message.contact.user_id !== message.from.id) return replyAndClearKeyboard(chatId, "Please share <b>your own</b> number with the button below the chat.");
    const linked = await linkCustomerChat(chatId, message.contact.phone_number);
    if (!linked.length) return replyAndClearKeyboard(chatId, "We could not find an account with this phone number. Ask your internet provider to put this number on your account, then try again with /start.");
    return replyAndClearKeyboard(chatId, [`✅ <b>Connected.</b> Sign-in codes and messages about your internet service will come here:`,
      ...linked.map((c) => `• ${escapeTelegram(c.organization.name)}: account <b>${escapeTelegram(c.accountRef)}</b>`), "", "Send <b>status</b> any time to check your connection, or /stop to stop these messages."].join("\n"));
  }
  // A customer asks "status" (or /status): the connection check for each of their accounts (p9 §24).
  if (message && message.chat.type === "private" && flags.billing && /^\s*\/?status(@\w+)?\s*$/i.test(message.text ?? "")) {
    const chatId = String(message.chat.id);
    const accounts = await prisma.customer.findMany({ where: { telegramChatId: chatId }, select: { id: true, organizationId: true, accountRef: true, organization: { select: { name: true } } } });
    if (!accounts.length) return reply(config, chatId, "This chat is not connected to an internet account yet. Send /start and share your phone number.");
    const parts: string[] = [];
    for (const a of accounts) {
      if (!(await hasModule(a.organizationId, "subscribers"))) continue;
      const c = await connectionCheck(a.organizationId, a.id);
      const mark = c.tone === "ok" ? "✅" : c.tone === "warn" ? "⚠️" : "🔴";
      parts.push([`${mark} <b>${escapeTelegram(c.title)}</b>`, `<i>${escapeTelegram(a.organization.name)} · ${escapeTelegram(a.accountRef)}</i>`, ...c.advice.map((x) => `• ${escapeTelegram(x)}`),
        c.report ? "To report it, open your account page → Support." : null].filter(Boolean).join("\n"));
    }
    return reply(config, chatId, parts.join("\n\n") || "This chat is not connected to an internet account yet. Send /start and share your phone number.");
  }
  const parsed = parseCommand(message?.text);
  if (!message || !parsed) return;
  const chat = message.chat;
  const chatId = String(chat.id);
  const isGroup = chat.type === "group" || chat.type === "supergroup";

  if (parsed.command === "stop" && !isGroup && flags.billing) {
    const n = await unlinkCustomerChat(chatId);
    return replyAndClearKeyboard(chatId, n ? "Done: account messages and sign-in codes will no longer come here. Send /start to connect again." : "This chat is not connected to an internet account.");
  }

  if (parsed.command === "start") {
    if (!isGroup && flags.billing && (!parsed.argument || parsed.argument.toLowerCase() === "c")) {
      return askForContact(chatId, "Hello! To get your internet account's <b>sign-in codes</b>, receipts and service messages here, tap <b>📱 Share my phone number</b> below. Use the number your provider has for your account.\n\n<i>Staff: connect for alerts from FiberOps → Network monitoring → Alerts.</i>");
    }
    if (isGroup || !parsed.argument) return reply(config, chatId, escapeTelegram(HELP));
    const code = await claimCode(parsed.argument, "USER", now);
    if (!code) return reply(config, chatId, "That code is not valid any more. Make a new one in FiberOps → Network monitoring → Alerts.");
    const user = await prisma.user.findUnique({ where: { id: code.userId }, select: { displayName: true } });
    await prisma.nmsAlertPreference.upsert({
      where: { userId: code.userId },
      create: { userId: code.userId, organizationId: code.organizationId, telegramChatId: chatId, telegramUsername: message.from?.username ?? null },
      update: { telegramChatId: chatId, telegramUsername: message.from?.username ?? null, telegram: true },
    });
    return reply(config, chatId, `✅ Linked to FiberOps as <b>${escapeTelegram(user?.displayName ?? "you")}</b>. Alerts for you will arrive here. Send /alarms to see what is active.`);
  }

  if (parsed.command === "link") {
    if (!isGroup) return reply(config, chatId, "Use /link in the group you want alerts in (add this bot to the group first).");
    const code = parsed.argument ? await claimCode(parsed.argument, "GROUP", now) : null;
    if (!code) return reply(config, chatId, "That code is not valid any more. An administrator can make a new one in FiberOps → Network monitoring → Alerts.");
    const title = chat.title ?? "Telegram group";
    await prisma.nmsTelegramChat.upsert({
      where: { organizationId_chatId: { organizationId: code.organizationId, chatId } },
      create: { organizationId: code.organizationId, chatId, title, linkedById: code.userId },
      update: { title },
    });
    return reply(config, chatId, `✅ <b>${escapeTelegram(title)}</b> is linked to FiberOps. An administrator can now add it to alert rules.`);
  }

  if (parsed.command === "alarms") {
    const organizationId = await organizationForChat(chatId);
    if (!organizationId) return reply(config, chatId, escapeTelegram(HELP));
    const alarms = await prisma.nmsAlarm.findMany({ where: { organizationId, state: { not: "CLEARED" }, suppressedReason: null }, orderBy: [{ severity: "asc" }, { openedAt: "asc" }], take: 15, select: { title: true, severity: true, state: true } });
    if (!alarms.length) return reply(config, chatId, "✅ No active alarms.");
    const mark: Record<string, string> = { CRITICAL: "🔴", MAJOR: "🟠", MINOR: "🟡", WARNING: "🔵" };
    return reply(config, chatId, [`<b>${alarms.length} active alarm${alarms.length === 1 ? "" : "s"}</b>`, ...alarms.map((a) => `${mark[a.severity] ?? "•"} ${escapeTelegram(a.severity.charAt(0) + a.severity.slice(1).toLowerCase())}: ${escapeTelegram(a.title)}${a.state === "ACKNOWLEDGED" ? " (acknowledged)" : ""}`)].join("\n"));
  }

  if (parsed.command === "help") return reply(config, chatId, escapeTelegram(HELP));
}

/** Read and handle new messages to the bot. Returns how many were handled. */
export async function processTelegramUpdates(config: TelegramConfig, now = new Date()) {
  const state = await prisma.nmsWorkerState.findUnique({ where: { key: OFFSET_KEY } });
  const offset = state ? Number(state.value) : 0;
  const updates = await getUpdates(config, offset);
  for (const update of updates) {
    try { await handleUpdate(config, update, now); } catch (error) { console.error("[nms-notifier] Telegram update failed:", error instanceof Error ? error.message : error); }
    await prisma.nmsWorkerState.upsert({ where: { key: OFFSET_KEY }, create: { key: OFFSET_KEY, value: String(update.update_id + 1) }, update: { value: String(update.update_id + 1) } });
  }
  return updates.length;
}
