import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canManageProjectCloseout, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const createSchema = z.object({
  description: z.string().trim().min(1),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("MEDIUM"),
  assignedTo: z.string().uuid().nullable().optional(),
  dueDate: z.string().date().nullable().optional(),
});
const patchSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["OPEN", "IN_PROGRESS", "CLOSED", "WAIVED"]).optional(),
  description: z.string().trim().min(1).optional(),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  dueDate: z.string().date().nullable().optional(),
  evidence: z.string().trim().optional().nullable(),
  waiverReason: z.string().trim().optional().nullable(),
});

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const items = await prisma.projectPunchItem.findMany({ where: { projectId: id, organizationId: session.organizationId }, orderBy: { createdAt: "desc" } });
  return NextResponse.json(items);
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageProjectCloseout(session.role)) return forbidden();
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  const project = await prisma.project.findFirst({ where: { id, organizationId: session.organizationId } });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  const item = await prisma.projectPunchItem.create({
    data: { organizationId: session.organizationId, projectId: id, description: input.description, severity: input.severity, assignedTo: input.assignedTo ?? null, dueDate: input.dueDate ? new Date(input.dueDate) : null, status: "OPEN", createdBy: session.id },
  });
  return NextResponse.json(item, { status: 201 });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageProjectCloseout(session.role)) return forbidden();
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  const existing = await prisma.projectPunchItem.findFirst({ where: { id: input.id, projectId: id, organizationId: session.organizationId } });
  if (!existing) return NextResponse.json({ error: "Punch item not found." }, { status: 404 });
  if (input.status === "WAIVED" && !input.waiverReason && !existing.waiverReason) return NextResponse.json({ error: "Waiver reason required." }, { status: 400 });
  const data: Prisma.ProjectPunchItemUpdateInput = {};
  if (input.status !== undefined) data.status = input.status;
  if (input.description !== undefined) data.description = input.description;
  if (input.severity !== undefined) data.severity = input.severity;
  if (input.assignedTo !== undefined) data.assignedTo = input.assignedTo;
  if (input.dueDate !== undefined) data.dueDate = input.dueDate ? new Date(input.dueDate) : null;
  if (input.evidence !== undefined) data.evidence = input.evidence;
  if (input.waiverReason !== undefined) data.waiverReason = input.waiverReason;
  if (input.status === "CLOSED" || input.status === "WAIVED") data.closedAt = new Date(); else if (input.status) data.closedAt = null;
  const item = await prisma.projectPunchItem.update({ where: { id: existing.id }, data });
  return NextResponse.json(item);
}