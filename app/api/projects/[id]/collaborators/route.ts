import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageProjectCloseout, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const schema = z.object({ partyType: z.string(), name: z.string().min(1), contactEmail: z.string().email().optional(), role: z.string().optional() });

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const items = await prisma.projectCollaborator.findMany({ where: { projectId: id, organizationId: session.organizationId } });
  return NextResponse.json(items);
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageProjectCloseout(session.role)) return forbidden();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid." }, { status: 400 });
  const input = parsed.data;
  const item = await prisma.projectCollaborator.create({
    data: { organizationId: session.organizationId, projectId: id, partyType: input.partyType, name: input.name, contactEmail: input.contactEmail, role: input.role },
  });
  return NextResponse.json(item, { status: 201 });
}