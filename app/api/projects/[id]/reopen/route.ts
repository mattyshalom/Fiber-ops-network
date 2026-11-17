import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isAdminRole, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";

const schema = z.object({ version: z.number().int().positive(), reason: z.string().trim().optional().nullable() });

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return NextResponse.json({ error: "Only administrators can reopen a closed project." }, { status: 403 });
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const closeout = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (!closeout) return NextResponse.json({ error: "Closeout not found." }, { status: 404 });
  if (closeout.status !== "CLOSED") return NextResponse.json({ error: "Only a closed project can be reopened.", code: "CLOSEOUT_NOT_CLOSED" }, { status: 409 });
  if (closeout.version !== parsed.data.version) return conflict(closeout.version);

  const updated = await prisma.$transaction(async (tx) => {
    const c = await tx.projectCloseout.update({ where: { id: closeout.id }, data: { status: "REOPENED", reopenedAt: new Date(), reopenedBy: session.id, reopenReason: parsed.data.reason ?? null, version: { increment: 1 } } });
    await tx.project.update({ where: { id }, data: { status: "ACTIVE" } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.PROJECT_REOPENED, entityType: "ProjectCloseout", entityId: closeout.id, details: {
      projectId: id,
      reason: parsed.data.reason ?? null,
      // Closing again replaces the snapshot; keep the superseded one recoverable here.
      supersededSnapshotHash: closeout.snapshotHash,
      supersededSnapshot: closeout.snapshot ?? null,
      supersededClosedAt: closeout.closedAt?.toISOString() ?? null,
    } as Prisma.InputJsonObject } });
    return c;
  });
  return NextResponse.json(updated);
}