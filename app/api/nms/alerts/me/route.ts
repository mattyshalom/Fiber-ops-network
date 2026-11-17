import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour time, e.g. 22:00.");
const schema = z.object({
  email: z.boolean().optional(),
  telegram: z.boolean().optional(),
  whatsapp: z.boolean().optional(),
  quietStart: time.nullable().optional(),
  quietEnd: time.nullable().optional(),
  timeZone: z.string().min(1).max(64).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown time zone.").optional(),
}).strict().refine((v) => (v.quietStart === undefined) === (v.quietEnd === undefined), "Set both quiet-hours times, or neither.");

async function view(userId: string) {
  const [user, prefs] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, phoneNumber: true, whatsappOptIn: true } }),
    prisma.nmsAlertPreference.findUnique({ where: { userId } }),
  ]);
  return {
    email: prefs?.email ?? true,
    telegram: prefs?.telegram ?? true,
    whatsapp: prefs?.whatsapp ?? false,
    quietStart: prefs?.quietStart ?? null,
    quietEnd: prefs?.quietEnd ?? null,
    timeZone: prefs?.timeZone ?? "Africa/Lagos",
    telegramLinked: !!prefs?.telegramChatId,
    telegramUsername: prefs?.telegramUsername ?? null,
    address: { email: user.email, phoneNumber: user.phoneNumber, whatsappOptIn: user.whatsappOptIn },
  };
}

/**
 * GET    /api/nms/alerts/me — my alert channels, quiet hours and where alerts go.
 * PUT    /api/nms/alerts/me — change them (critical alarms ignore quiet hours).
 * DELETE /api/nms/alerts/me — disconnect my Telegram.
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  return NextResponse.json(await view(session.id));
}

export async function PUT(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  await prisma.nmsAlertPreference.upsert({
    where: { userId: session.id },
    create: { userId: session.id, organizationId: session.organizationId, ...parsed.data },
    update: parsed.data,
  });
  return NextResponse.json(await view(session.id));
}

export async function DELETE() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  await prisma.nmsAlertPreference.updateMany({ where: { userId: session.id }, data: { telegramChatId: null, telegramUsername: null } });
  return NextResponse.json(await view(session.id));
}
