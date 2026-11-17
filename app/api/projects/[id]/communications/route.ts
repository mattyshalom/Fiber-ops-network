import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const schema = z.object({ channel: z.string().default("NOTE"), subject: z.string().optional(), body: z.string().min(1) });

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const items = await prisma.projectCommunication.findMany({ where: { projectId: id, organizationId: session.organizationId }, orderBy: { createdAt: "desc" } });
  return NextResponse.json(items);
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid." }, { status: 400 });
  const input = parsed.data;
  const item = await prisma.projectCommunication.create({
    data: { organizationId: session.organizationId, projectId: id, authorId: session.id, channel: input.channel, subject: input.subject, body: input.body },
  });
  return NextResponse.json(item, { status: 201 });
}