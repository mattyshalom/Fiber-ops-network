import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canInspectClosure, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { CLOSURE_INSPECTION_CADENCE_DAYS, nextDueAt as computeNextDue, normalizeClosureProfile } from "@/lib/closure";
import { mergeTopLevelProperties } from "@/lib/properties-merge";
import { AUDIT } from "@/lib/audit-events";

const schema = z.object({
  sealState: z.string(),
  condition: z.string(),
  findings: z.string().trim().optional().nullable(),
  correctiveAction: z.string().trim().optional().nullable(),
  traySummary: z.string().trim().optional().nullable(),
  splicesObserved: z.number().int().nonnegative().optional().nullable(),
  photoUrls: z.array(z.string()).default([]),
  inspectionCadenceDays: z.number().int().positive().optional(),
});

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const closure = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "CLOSURE" } });
  if (!closure) return NextResponse.json({ error: "Closure not found." }, { status: 404 });
  const items = await prisma.closureInspection.findMany({ where: { closureId: id, organizationId: session.organizationId }, orderBy: { inspectedAt: "desc" } });
  return NextResponse.json(items);
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canInspectClosure(session.role)) return forbidden();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  const closure = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "CLOSURE" } });
  if (!closure) return NextResponse.json({ error: "Closure not found." }, { status: 404 });

  const props = (closure.properties && typeof closure.properties === "object" ? closure.properties : {}) as Record<string, unknown>;
  const profile = normalizeClosureProfile(props.closure ?? {});
  const cadence = input.inspectionCadenceDays ?? profile.inspectionCadenceDays ?? CLOSURE_INSPECTION_CADENCE_DAYS;
  const inspectedAt = new Date();
  const nextDue = computeNextDue(inspectedAt, cadence);

  const insp = await prisma.$transaction(async (tx) => {
    const created = await tx.closureInspection.create({
      data: {
        organizationId: session.organizationId,
        closureId: id,
        inspectedBy: session.id,
        inspectedAt,
        sealState: input.sealState,
        condition: input.condition,
        findings: input.findings ?? null,
        correctiveAction: input.correctiveAction ?? null,
        traySummary: input.traySummary ?? null,
        splicesObserved: input.splicesObserved ?? null,
        photoUrls: input.photoUrls ?? [],
        nextDueAt: nextDue,
      },
    });
    const updatedClosureProps = mergeTopLevelProperties(props, {
      closure: {
        ...profile,
        sealState: input.sealState,
        condition: input.condition,
        inspectionCadenceDays: cadence,
        lastInspectedAt: inspectedAt.toISOString(),
        nextInspectionDueAt: nextDue.toISOString(),
      },
    });
    await tx.asset.update({ where: { id }, data: { properties: updatedClosureProps as Prisma.InputJsonObject, version: { increment: 1 } } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.CLOSURE_INSPECTION_RECORDED, entityType: "Asset", entityId: id, details: { inspectionId: created.id, sealState: input.sealState, condition: input.condition, nextDueAt: nextDue.toISOString() } } });
    return created;
  });
  return NextResponse.json(insp, { status: 201 });
}