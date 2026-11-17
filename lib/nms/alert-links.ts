import { randomInt } from "node:crypto";
import { getMe, telegramConfig } from "@/lib/nms/telegram";
import { prisma } from "@/lib/prisma";

/** One-time codes for linking Telegram (8 characters, no look-alikes, 15 minutes). */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LINK_CODE_MINUTES = 15;

export async function createLinkCode(organizationId: string, userId: string, purpose: "USER" | "GROUP") {
  const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  const expiresAt = new Date(Date.now() + LINK_CODE_MINUTES * 60_000);
  // A new code replaces the person's unused ones for the same purpose.
  await prisma.nmsLinkCode.deleteMany({ where: { userId, purpose, usedAt: null } });
  await prisma.nmsLinkCode.create({ data: { code, organizationId, userId, purpose, expiresAt } });
  return { code, expiresAt };
}

let botName: { value: string | null; at: number } | null = null;

/** The bot's @username (for t.me links), cached for 10 minutes. */
export async function telegramBotUsername() {
  const config = telegramConfig();
  if (!config) return null;
  if (process.env.TELEGRAM_BOT_USERNAME?.trim()) return process.env.TELEGRAM_BOT_USERNAME.trim().replace(/^@/, "");
  if (botName && Date.now() - botName.at < 600_000) return botName.value;
  const value = await getMe(config).then((me) => me.username).catch(() => null);
  botName = { value, at: Date.now() };
  return value;
}
