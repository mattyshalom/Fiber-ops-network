import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { configuredSenders, type ChannelName } from "@/lib/nms/notify";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

const schema = z.object({ channel: z.enum(["EMAIL", "TELEGRAM", "WHATSAPP"]) }).strict();

/** POST /api/nms/alerts/test { channel } — send a test alert to myself on one channel. */
export async function POST(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose EMAIL, TELEGRAM or WHATSAPP." }, { status: 400 });
  const channel = parsed.data.channel as ChannelName;
  const send = configuredSenders()[channel];
  if (!send) return NextResponse.json({ error: `${channel.toLowerCase()} is not set up on this server.` }, { status: 409 });
  const [user, prefs] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: session.id }, select: { email: true, phoneNumber: true, whatsappOptIn: true, displayName: true } }),
    prisma.nmsAlertPreference.findUnique({ where: { userId: session.id } }),
  ]);
  const address = channel === "EMAIL" ? user.email : channel === "TELEGRAM" ? prefs?.telegramChatId : user.whatsappOptIn ? user.phoneNumber : null;
  if (!address) {
    return NextResponse.json({ error: channel === "TELEGRAM" ? "Connect your Telegram first." : channel === "WHATSAPP" ? "Add a phone number and WhatsApp consent to your profile first." : "Your account has no e-mail address." }, { status: 409 });
  }
  const limited = rateLimited(RATE_LIMITS.nmsAlertTest, session.id, "Too many test messages. Try again in a minute.");
  if (limited) return limited;
  const text = `Test alert for ${user.displayName}. FiberOps monitoring alerts will arrive here.`;
  try {
    await send(address, {
      subject: "[FiberOps] Test alert", text, html: `<p>${text}</p>`, telegramHtml: `🔔 ${text}`,
      whatsapp: { "1": "Test", "2": "FiberOps test alert", "3": text }, alarmId: null, ackable: false,
    });
  } catch (error) {
    return NextResponse.json({ error: `Not delivered: ${error instanceof Error ? error.message : "unknown error"}` }, { status: 502 });
  }
  return NextResponse.json({ sent: true, channel });
}
