import { NextResponse } from "next/server";
import { z } from "zod";
import { createLinkCode, LINK_CODE_MINUTES, telegramBotUsername } from "@/lib/nms/alert-links";
import { requireNms } from "@/lib/nms/api";
import { telegramConfig } from "@/lib/nms/telegram";
import { canManageNms } from "@/lib/roles";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

const schema = z.object({ purpose: z.enum(["USER", "GROUP"]) }).strict();

/**
 * POST /api/nms/alerts/link-code { purpose: USER | GROUP } — a one-time code
 * (15 minutes) to link Telegram. USER: anyone, for their own alerts; the reply
 * includes a t.me link that opens the bot with the code. GROUP: administrators,
 * to link a group chat (add the bot to the group, then send /link <code> there).
 */
export async function POST(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { purpose: \"USER\" | \"GROUP\" }." }, { status: 400 });
  if (parsed.data.purpose === "GROUP" && !canManageNms(session.role)) return NextResponse.json({ error: "Only administrators can link a Telegram group." }, { status: 403 });
  if (!telegramConfig()) return NextResponse.json({ error: "Telegram is not set up on this server (TELEGRAM_BOT_TOKEN)." }, { status: 409 });
  const limited = rateLimited(RATE_LIMITS.nmsLinkCode, session.id, "Too many codes. Try again in a few minutes.");
  if (limited) return limited;
  const { code, expiresAt } = await createLinkCode(session.organizationId, session.id, parsed.data.purpose);
  const username = await telegramBotUsername();
  return NextResponse.json({
    code, expiresAt, minutes: LINK_CODE_MINUTES, botUsername: username,
    deepLink: parsed.data.purpose === "USER" && username ? `https://t.me/${username}?start=${code}` : null,
    instruction: parsed.data.purpose === "USER"
      ? `Open the bot${username ? ` @${username}` : ""} in Telegram and send: /start ${code}`
      : `Add${username ? ` @${username}` : " the bot"} to the group, then send in the group: /link ${code}`,
  });
}
