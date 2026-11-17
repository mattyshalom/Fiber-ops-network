import { NextResponse } from "next/server";
import { z } from "zod";
import { interfaceSelect, requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({
  monitored: z.boolean().optional(),
  /** Correct the detected medium; null returns to automatic detection. */
  mediaOverride: z.enum(["OPTICAL", "ELECTRICAL", "VIRTUAL"]).nullable().optional(),
}).strict().refine((value) => value.monitored !== undefined || value.mediaOverride !== undefined, "Nothing to change.");

/**
 * PATCH /api/nms/interfaces/:id { monitored?, mediaOverride? } — NOC and administrators.
 * Monitored interfaces keep traffic and error history for graphs; every
 * interface reports its state and current rates either way. mediaOverride
 * corrects port-type detection (e.g. a copper module in an SFP slot).
 */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { monitored: true | false } and/or { mediaOverride: \"OPTICAL\" | \"ELECTRICAL\" | \"VIRTUAL\" | null }." }, { status: 400 });
  const existing = await prisma.nmsInterface.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true } });
  if (!existing) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  const updated = await prisma.nmsInterface.update({ where: { id }, data: parsed.data, select: interfaceSelect });
  return NextResponse.json(updated);
}
