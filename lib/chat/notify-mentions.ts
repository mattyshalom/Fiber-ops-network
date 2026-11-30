import { plainText } from "@/lib/chat/tokens";
import { inQuietHours } from "@/lib/nms/messages";
import type { ChannelSenders, OutgoingMessage } from "@/lib/nms/notify";
import { escapeTelegram } from "@/lib/nms/telegram";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * People who were @mentioned (or sent a direct message) and have not seen it
 * within MENTION_DELAY are told outside the app: by Telegram if they connected
 * it, otherwise by e-mail. Quiet hours hold them. Several at once become one
 * message. Run by scripts/nms-notifier.ts when CHAT_ENABLED is on.
 */
export const MENTION_DELAY_MS = 2 * 60_000;

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function notifyMentions(senders: ChannelSenders, options: { now?: Date; appUrl?: string | null; delayMs?: number } = {}) {
  const now = options.now ?? new Date();
  const appUrl = (options.appUrl ?? process.env.APP_URL?.trim() ?? "").replace(/\/$/, "") || null;
  const due = await prisma.chatMention.findMany({
    where: {
      seenAt: null, notifiedAt: null,
      createdAt: { lte: new Date(now.getTime() - (options.delayMs ?? MENTION_DELAY_MS)), gte: new Date(now.getTime() - 24 * 3_600_000) },
      message: { deletedAt: null, channel: { organization: moduleWhere("chat") } },
    },
    include: {
      user: { select: { id: true, email: true, isActive: true, nmsAlertPreference: true } },
      message: { select: { body: true, channelId: true, author: { select: { displayName: true } }, channel: { select: { kind: true, name: true } } } },
    },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  const byUser = new Map<string, typeof due>();
  for (const m of due) byUser.set(m.userId, [...(byUser.get(m.userId) ?? []), m]);
  const result = { sent: 0, skipped: 0, failed: 0 };

  for (const mentions of byUser.values()) {
    const { user } = mentions[0];
    const prefs = user.nmsAlertPreference;
    const ids = mentions.map((m) => m.id);
    const mark = (status: string) => prisma.chatMention.updateMany({ where: { id: { in: ids } }, data: { notifiedAt: now, notifyStatus: status } });
    if (!user.isActive || (prefs && inQuietHours(prefs.quietStart, prefs.quietEnd, prefs.timeZone, now))) { await mark("SKIPPED"); result.skipped += ids.length; continue; }
    const telegram = (prefs?.telegram ?? true) && prefs?.telegramChatId && senders.TELEGRAM ? { send: senders.TELEGRAM, address: prefs.telegramChatId } : null;
    const email = (prefs?.email ?? true) && user.email && senders.EMAIL ? { send: senders.EMAIL, address: user.email } : null;
    const channel = telegram ?? email;
    if (!channel) { await mark("SKIPPED"); result.skipped += ids.length; continue; }

    const where = (m: (typeof mentions)[number]) => (m.message.channel.kind === "DIRECT" ? "a direct message" : `#${m.message.channel.name}`);
    const line = (m: (typeof mentions)[number]) => {
      const text = plainText(m.message.body).replace(/\s+/g, " ").trim() || "shared a file";
      return `${m.message.author?.displayName ?? "Someone"} in ${where(m)}: “${text.length > 160 ? `${text.slice(0, 157)}…` : text}”`;
    };
    const link = appUrl ? `${appUrl}/?chat=${encodeURIComponent(mentions[mentions.length - 1].message.channelId)}` : null;
    const title = mentions.length === 1
      ? (mentions[0].message.channel.kind === "DIRECT" ? `${mentions[0].message.author?.displayName ?? "Someone"} sent you a message` : `${mentions[0].message.author?.displayName ?? "Someone"} mentioned you in ${where(mentions[0])}`)
      : `${mentions.length} messages for you in FiberOps chat`;
    const lines = mentions.slice(0, 10).map(line);
    const message: OutgoingMessage = {
      subject: `[FiberOps chat] ${title}`,
      text: [title, ...lines, link && `Reply in FiberOps: ${link}`].filter(Boolean).join("\n"),
      html: `<p><strong>${escapeHtml(title)}</strong></p>${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}${link ? `<p><a href="${escapeHtml(link)}">Reply in FiberOps</a></p>` : ""}`,
      telegramHtml: [`💬 <b>${escapeTelegram(title)}</b>`, ...lines.map(escapeTelegram), link && `<a href="${escapeTelegram(link)}">Reply in FiberOps</a>`].filter(Boolean).join("\n"),
      whatsapp: { "1": "Chat", "2": title, "3": lines[0] ?? "" },
      alarmId: null, ackable: false,
    };
    try {
      await channel.send(channel.address, message);
      await mark("SENT");
      result.sent += ids.length;
    } catch {
      await mark("FAILED");
      result.failed += ids.length;
    }
  }
  return result;
}
