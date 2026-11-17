import { NextResponse } from "next/server";
import { canManageProjectCloseout, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";
import { toJson } from "@/lib/json";
import { normalizeGates } from "@/lib/closeout";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const closeout = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (!closeout) return NextResponse.json(null);
  const punchOpenCount = await prisma.projectPunchItem.count({ where: { projectId: id, organizationId: session.organizationId, status: { in: ["OPEN", "IN_PROGRESS"] } } });
  return NextResponse.json({ ...closeout, gates: normalizeGates(closeout.gates), punchOpenCount });
}

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageProjectCloseout(session.role)) return forbidden();
  const project = await prisma.project.findFirst({ where: { id, organizationId: session.organizationId } });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const existing = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (existing) {
    const punchOpenCount = await prisma.projectPunchItem.count({ where: { projectId: id, organizationId: session.organizationId, status: { in: ["OPEN", "IN_PROGRESS"] } } });
    return NextResponse.json({ ...existing, gates: normalizeGates(existing.gates), punchOpenCount });
  }

  const created = await prisma.$transaction(async (tx) => {
    const closeout = await tx.projectCloseout.create({
      data: { organizationId: session.organizationId, projectId: id, status: "DRAFT", gates: toJson(normalizeGates({})), waivers: [], signoffs: {} },
    });
    await tx.auditEvent.create({
      data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.PROJECT_CLOSEOUT_INITIATED, entityType: "ProjectCloseout", entityId: closeout.id, details: { projectId: id } },
    });
    return closeout;
  });
  return NextResponse.json({ ...created, gates: normalizeGates(created.gates), punchOpenCount: 0 }, { status: 201 });
}