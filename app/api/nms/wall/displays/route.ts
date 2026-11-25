import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { createWallDisplay, MAX_DISPLAYS } from "@/lib/nms/wall-display";
import { prisma } from "@/lib/prisma";

const schema = z.object({ name: z.string().trim().min(2, "Name the display, e.g. NOC room TV.").max(60) }).strict();

/** GET /api/nms/wall/displays — wall TV links (administrators). */
export async function GET() {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const rows = await prisma.nmsWallDisplay.findMany({ where: { organizationId: session.organizationId, revokedAt: null }, orderBy: { createdAt: "asc" },
    select: { id: true, name: true, createdAt: true, lastSeenAt: true, createdBy: { select: { displayName: true } } } });
  return NextResponse.json(rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt, createdBy: r.createdBy?.displayName ?? null })));
}

/** POST /api/nms/wall/displays { name } — the link (with its secret) is returned once. */
export async function POST(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Name the display." }, { status: 400 });
  if (await prisma.nmsWallDisplay.count({ where: { organizationId: session.organizationId, revokedAt: null } }) >= MAX_DISPLAYS) return NextResponse.json({ error: `At most ${MAX_DISPLAYS} wall displays.` }, { status: 409 });
  const d = await createWallDisplay(session.organizationId, session.id, parsed.data.name);
  return NextResponse.json({ id: d.id, name: d.name, path: `/wall/${d.token}` }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
