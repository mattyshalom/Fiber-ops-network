import { NextResponse } from "next/server";
import { z } from "zod";
import { canCloseProject, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { buildCloseoutSnapshot, canFinalizeCloseout, normalizeGates, reconciliationVariancePct, BOQ_VARIANCE_TOLERANCE_PCT } from "@/lib/closeout";
import { AUDIT } from "@/lib/audit-events";
import { toJson } from "@/lib/json";

const schema = z.object({ version: z.number().int().positive() });

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

function estimateBoqTotals(boqItems: unknown): { planned: number; actual: number } {
  const items = (boqItems && typeof boqItems === "object" ? boqItems : {}) as Record<string, unknown>;
  const planned = Number(items.materialCost ?? items.totalCost ?? 0) || 0;
  const actual = Number(items.actualMaterialCost ?? items.actualTotalCost ?? items.materialCost ?? items.totalCost ?? 0) || 0;
  return { planned, actual };
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canCloseProject(session.role)) return forbidden();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });

  const closeout = await prisma.projectCloseout.findFirst({ where: { projectId: id, organizationId: session.organizationId } });
  if (!closeout) return NextResponse.json({ error: "Closeout not initiated." }, { status: 400 });
  if (closeout.status === "CLOSED") return NextResponse.json(closeout);
  if (closeout.version !== parsed.data.version) return conflict(closeout.version);

  const [project, revision, boq, assets, punchItems] = await Promise.all([
    prisma.project.findFirst({ where: { id, organizationId: session.organizationId } }),
    prisma.projectRevision.findFirst({ where: { projectId: id, organizationId: session.organizationId }, orderBy: { version: "desc" } }),
    prisma.projectBOQ.findFirst({ where: { projectId: id, organizationId: session.organizationId }, orderBy: { version: "desc" } }),
    prisma.asset.findMany({ where: { projectId: id, organizationId: session.organizationId } }),
    prisma.projectPunchItem.findMany({ where: { projectId: id, organizationId: session.organizationId } }),
  ]);
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const gates = normalizeGates(closeout.gates);
  const punchOpenCount = punchItems.filter((p) => p.status === "OPEN" || p.status === "IN_PROGRESS").length;
  const totals = estimateBoqTotals(boq?.items ?? null);
  const variancePct = reconciliationVariancePct(totals.planned, totals.actual);
  const boqWaived = gates.boqReconciliation?.status === "WAIVED" || gates.boqReconciliation?.status === "NA";
  const reconciliationWithinTolerance = Math.abs(variancePct) <= BOQ_VARIANCE_TOLERANCE_PCT || totals.planned === 0;
  const reconciliation = { planned: totals.planned, actual: totals.actual, variancePct, tolerancePct: BOQ_VARIANCE_TOLERANCE_PCT, withinTolerance: reconciliationWithinTolerance || boqWaived };

  const canFinalize = canFinalizeCloseout({ gates, signoffs: closeout.signoffs, punchOpenCount, reconciliationWithinTolerance, boqWaived });
  if (!canFinalize.ok) {
    return NextResponse.json({ error: "Project cannot be closed.", reasons: canFinalize.reasons, reconciliation }, { status: 400 });
  }

  const now = new Date();
  const { snapshot, hash } = buildCloseoutSnapshot({
    project,
    revision,
    boq,
    assets,
    reconciliation,
    punchItems,
    handover: gates.handover?.evidence ? { evidence: gates.handover.evidence } : null,
    signoffs: closeout.signoffs ?? {},
    waivers: closeout.waivers ?? [],
    gates,
    closeoutVersion: closeout.version + 1,
    closedAt: now.toISOString(),
    closedBy: session.id,
  });

  const updated = await prisma.$transaction(async (tx) => {
    const c = await tx.projectCloseout.update({
      where: { id: closeout.id },
      data: { status: "CLOSED", gates: toJson(gates), snapshot: toJson(snapshot), snapshotHash: hash, closedAt: now, closedBy: session.id, version: { increment: 1 } },
    });
    await tx.project.update({ where: { id }, data: { status: "COMPLETED" } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.PROJECT_CLOSED, entityType: "ProjectCloseout", entityId: closeout.id, details: { projectId: id, snapshotHash: hash } } });
    return c;
  });
  return NextResponse.json({ ...updated, gates: normalizeGates(updated.gates), snapshotHash: hash });
}