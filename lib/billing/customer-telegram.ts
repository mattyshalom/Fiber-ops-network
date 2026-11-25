import { normalizePhone } from "@/lib/billing/whatsapp";
import { callTelegram, escapeTelegram, getMe, sendTelegramMessage, TelegramError, telegramConfig } from "@/lib/nms/telegram";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Telegram for customers (docs/p9-billing.md §23): free, no templates. A customer
 * links by opening the bot and sharing their own phone number (Telegram vouches
 * that it is theirs); every account with that number is linked to that chat. After
 * that, sign-in codes and account messages go there (after WhatsApp when it is set
 * up, before e-mail). /stop in the bot, or the customer page, disconnects.
 */

let cachedUsername: string | null = null;

/** The bot's user name, from TELEGRAM_BOT_USERNAME or asked from Telegram once. */
export async function botUsername() {
  const fromEnv = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "");
  if (fromEnv) return fromEnv;
  if (cachedUsername) return cachedUsername;
  const config = telegramConfig();
  if (!config) return null;
  try { cachedUsername = (await getMe(config)).username; } catch { return null; }
  return cachedUsername;
}

/** Link to open the bot ready to connect (the bot then asks for the phone number). */
export async function customerBotLink() {
  const name = await botUsername();
  return name ? `https://t.me/${name}?start=c` : null;
}

export const customerTelegramReady = () => !!telegramConfig();

/**
 * Send to a customer's Telegram. If the customer blocked the bot or deleted the
 * chat, the link is removed (they can connect again) and the send fails.
 */
export async function sendCustomerTelegram(chatId: string, html: string) {
  const config = telegramConfig();
  if (!config) throw new Error("Telegram is not set up (TELEGRAM_BOT_TOKEN).");
  try {
    await sendTelegramMessage(config, chatId, html);
  } catch (error) {
    if (error instanceof TelegramError && (error.status === 403 || (error.status === 400 && /chat not found/i.test(error.message)))) {
      await prisma.customer.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } });
    }
    throw error;
  }
}

/** Plain notice text (subject + body) as a Telegram message. */
export const telegramFromText = (subject: string, text: string) => `<b>${escapeTelegram(subject)}</b>\n\n${escapeTelegram(text)}`;

/** Accounts whose phone number is this one (any organization on this platform). */
export async function customersByPhone(raw: string) {
  const e164 = normalizePhone(raw.startsWith("+") ? raw : /^234/.test(raw) ? `+${raw}` : raw);
  if (!e164) return [];
  const last10 = e164.replace(/\D/g, "").slice(-10);
  const candidates = await prisma.$queryRaw<Array<{ id: string; phone: string }>>`
    SELECT id, phone FROM "Customer" WHERE phone IS NOT NULL AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 10) = ${last10}`;
  return candidates.filter((c) => normalizePhone(c.phone) === e164).map((c) => c.id);
}

/** Link every account with this phone number to the chat. Returns what was linked. */
export async function linkCustomerChat(chatId: string, phone: string) {
  // Only organizations with the subscribers module (docs/p11-modules.md).
  const ids = (await prisma.customer.findMany({ where: { id: { in: await customersByPhone(phone) }, organization: moduleWhere("subscribers") }, select: { id: true } })).map((c) => c.id);
  if (!ids.length) return [];
  await prisma.customer.updateMany({ where: { id: { in: ids } }, data: { telegramChatId: chatId } });
  const linked = await prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, organizationId: true, accountRef: true, name: true, organization: { select: { name: true } } } });
  await prisma.auditEvent.createMany({ data: linked.map((c) => ({ organizationId: c.organizationId, actorId: null, action: "CUSTOMER_TELEGRAM_LINKED", entityType: "Customer", entityId: c.id, details: { label: `${c.accountRef} · ${c.name}: Telegram connected by the customer` } })) });
  return linked;
}

/** Disconnect a chat from every account (the customer sent /stop). */
export async function unlinkCustomerChat(chatId: string) {
  const linked = await prisma.customer.findMany({ where: { telegramChatId: chatId }, select: { id: true, organizationId: true, accountRef: true, name: true } });
  if (!linked.length) return 0;
  await prisma.customer.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } });
  await prisma.auditEvent.createMany({ data: linked.map((c) => ({ organizationId: c.organizationId, actorId: null, action: "CUSTOMER_TELEGRAM_UNLINKED", entityType: "Customer", entityId: c.id, details: { label: `${c.accountRef} · ${c.name}: Telegram disconnected` } })) });
  return linked.length;
}

/** Ask for the phone number with Telegram's own "share contact" button. */
export async function askForContact(chatId: string, intro: string) {
  const config = telegramConfig();
  if (!config) return;
  await callTelegram(config, "sendMessage", {
    chat_id: chatId, text: intro, parse_mode: "HTML",
    reply_markup: { keyboard: [[{ text: "📱 Share my phone number", request_contact: true }]], resize_keyboard: true, one_time_keyboard: true },
  }).catch(() => {});
}

/** Reply and take the share-contact keyboard away. */
export async function replyAndClearKeyboard(chatId: string, html: string) {
  const config = telegramConfig();
  if (!config) return;
  await callTelegram(config, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: true, reply_markup: { remove_keyboard: true } }).catch(() => {});
}
