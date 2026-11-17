import { NextResponse } from "next/server";
import { telegramBotUsername } from "@/lib/nms/alert-links";
import { requireNms } from "@/lib/nms/api";
import { channelStatus } from "@/lib/nms/notify";

/** GET /api/nms/alerts/status — which alert channels this server has set up (no secrets). */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const status = channelStatus();
  return NextResponse.json({
    ...status,
    telegram: { ...status.telegram, username: status.telegram.configured ? await telegramBotUsername() : null },
    links: { configured: !!process.env.APP_URL?.trim() },
  });
}
