/**
 * Telegram Bot API client (https://core.telegram.org/bots/api), used by the
 * NMS notifier. One bot per deployment: TELEGRAM_BOT_TOKEN from @BotFather.
 * Messages to the bot are read by long-polling getUpdates from the worker, so
 * no public webhook URL is needed. TELEGRAM_API_BASE exists for tests only.
 */

export type TelegramConfig = { token: string; apiBase: string };

export function telegramConfig(env: Record<string, string | undefined> = process.env): TelegramConfig | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) return null;
  return { token, apiBase: (env.TELEGRAM_API_BASE?.trim() || "https://api.telegram.org").replace(/\/$/, "") };
}

export class TelegramError extends Error {
  constructor(message: string, public status: number, public retryAfterSeconds: number | null = null) { super(message); }
}

export async function callTelegram<T>(config: TelegramConfig, method: string, body: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
  const response = await fetch(`${config.apiBase}/bot${config.token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => null) as { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } } | null;
  if (!response.ok || !data?.ok) {
    // Never include the token (it is in the URL) in errors.
    throw new TelegramError(`Telegram ${method} failed: ${data?.description ?? `HTTP ${response.status}`}`, response.status, data?.parameters?.retry_after ?? null);
  }
  return data.result as T;
}

export type InlineButton = { text: string; callback_data?: string; url?: string };

export function sendTelegramMessage(config: TelegramConfig, chatId: string, html: string, buttons: InlineButton[] = []) {
  return callTelegram(config, "sendMessage", {
    chat_id: chatId,
    text: html,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(buttons.length ? { reply_markup: { inline_keyboard: [buttons] } } : {}),
  });
}

export type TelegramUpdate = {
  update_id: number;
  message?: { message_id: number; text?: string; chat: { id: number; type: string; title?: string; username?: string }; from?: { id: number; username?: string; first_name?: string };
    /** A shared contact (customers link by sharing their own number). */
    contact?: { phone_number: string; user_id?: number; first_name?: string } };
  callback_query?: { id: string; data?: string; from: { id: number; username?: string }; message?: { message_id: number; chat: { id: number; type: string } } };
};

export function getUpdates(config: TelegramConfig, offset: number) {
  return callTelegram<TelegramUpdate[]>(config, "getUpdates", { offset, timeout: 0, allowed_updates: ["message", "callback_query"] });
}

export function getMe(config: TelegramConfig) {
  return callTelegram<{ id: number; username: string; first_name: string }>(config, "getMe");
}

/** Escape text for Telegram's HTML parse mode. */
export function escapeTelegram(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
