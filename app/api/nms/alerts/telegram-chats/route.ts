import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/** GET /api/nms/alerts/telegram-chats — Telegram groups linked to the organization. */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const chats = await prisma.nmsTelegramChat.findMany({ where: { organizationId: session.organizationId }, select: { id: true, title: true, createdAt: true, _count: { select: { recipients: true } } }, orderBy: { title: "asc" } });
  return NextResponse.json(chats);
}
