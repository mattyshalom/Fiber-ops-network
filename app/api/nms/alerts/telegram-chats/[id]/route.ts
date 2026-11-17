import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** DELETE /api/nms/alerts/telegram-chats/:id — unlink a group (administrators); it is removed from every rule. */
export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Group not found." }, { status: 404 });
  const chat = await prisma.nmsTelegramChat.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, title: true } });
  if (!chat) return NextResponse.json({ error: "Group not found." }, { status: 404 });
  await prisma.$transaction([
    prisma.nmsTelegramChat.delete({ where: { id } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_TELEGRAM_GROUP_REMOVED, entityType: "NmsTelegramChat", entityId: id, details: { label: `Telegram group "${chat.title}" unlinked` } } }),
  ]);
  return NextResponse.json({ deleted: true });
}
