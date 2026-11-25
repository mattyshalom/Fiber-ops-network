import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/** DELETE /api/nms/wall/displays/:id — withdraw a wall TV's link (administrators). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Display not found." }, { status: 404 });
  const d = await prisma.nmsWallDisplay.findFirst({ where: { id, organizationId: session.organizationId, revokedAt: null }, select: { id: true, name: true } });
  if (!d) return NextResponse.json({ error: "Display not found." }, { status: 404 });
  await prisma.$transaction([
    prisma.nmsWallDisplay.update({ where: { id }, data: { revokedAt: new Date() } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "NMS_WALL_DISPLAY_REVOKED", entityType: "NmsWallDisplay", entityId: id, details: { label: `Wall display "${d.name}" withdrawn` } } }),
  ]);
  return NextResponse.json({ ok: true });
}
