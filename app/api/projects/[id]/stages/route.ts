import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageProjectCloseout, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const STAGE_NAMES = ["Planning", "Design", "Procurement", "Construction", "Commissioning", "Closeout"];

const initSchema = z.object({ stages: z.array(z.string()).optional() });

const updateSchema = z.object({
  stageId: z.string().uuid(),
  status: z.enum(["NOT_STARTED", "IN_PROGRESS", "COMPLETE"]),
  version: z.number().int().positive().optional(),
});

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const stages = await prisma.projectStage.findMany({
    where: { projectId: id, organizationId: session.organizationId },
    orderBy: { order: "asc" },
  });
  return NextResponse.json(stages);
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageProjectCloseout(session.role)) return forbidden();
  const project = await prisma.project.findFirst({ where: { id, organizationId: session.organizationId } });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  const parsed = initSchema.safeParse(await req.json().catch(() => null));
  const names = parsed.success && parsed.data.stages ? parsed.data.stages : STAGE_NAMES;
  const existing = await prisma.projectStage.findMany({ where: { projectId: id, organizationId: session.organizationId } });
  if (existing.length > 0) return NextResponse.json(existing);
  const created = await prisma.$transaction(
    names.map((name, i) =>
      prisma.projectStage.create({
        data: { organizationId: session.organizationId, projectId: id, name, order: i + 1, status: "NOT_STARTED" },
      })
    )
  );
  return NextResponse.json(created, { status: 201 });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageProjectCloseout(session.role)) return forbidden();
  const parsed = updateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid." }, { status: 400 });
  const { stageId, status } = parsed.data;
  const stage = await prisma.projectStage.findFirst({ where: { id: stageId, projectId: id, organizationId: session.organizationId } });
  if (!stage) return NextResponse.json({ error: "Stage not found." }, { status: 404 });
  const updated = await prisma.projectStage.update({
    where: { id: stageId },
    data: { status, completedAt: status === "COMPLETE" ? new Date() : null, completedBy: status === "COMPLETE" ? session.id : null },
  });
  return NextResponse.json(updated);
}