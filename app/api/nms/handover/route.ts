import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

const schema = z.object({ body: z.string().trim().min(3, "Write the note.").max(2000) }).strict();

/** GET /api/nms/handover — recent shift handover notes. */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const notes = await prisma.nmsHandoverNote.findMany({ where: { organizationId: session.organizationId }, orderBy: { createdAt: "desc" }, take: 30,
    select: { id: true, body: true, createdAt: true, author: { select: { displayName: true } } } });
  return NextResponse.json(notes.map((n) => ({ id: n.id, body: n.body, at: n.createdAt, by: n.author?.displayName ?? null })));
}

/** POST /api/nms/handover { body } — NOC engineers and administrators leave a note for the next shift. */
export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Write the note." }, { status: 400 });
  const note = await prisma.nmsHandoverNote.create({ data: { organizationId: session.organizationId, authorId: session.id, body: parsed.data.body }, select: { id: true } });
  await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "NMS_HANDOVER_NOTE", entityType: "NmsHandoverNote", entityId: note.id, details: { label: `Shift handover note: ${parsed.data.body.slice(0, 80)}` } } });
  return NextResponse.json({ id: note.id }, { status: 201 });
}
