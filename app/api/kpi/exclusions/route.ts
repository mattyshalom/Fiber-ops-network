import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { canAppraise, requireKpi } from "@/lib/kpi/access";
import { loadTarget } from "@/lib/kpi/service";
import { prisma } from "@/lib/prisma";

const schema = z.object({
  userId: z.string().uuid(),
  entityType: z.enum(["Incident", "AssetSurvey", "NmsAlarm", "ProjectPunchItem", "Asset"]),
  entityId: z.string().uuid(),
  reason: z.string().trim().min(5).max(500),
}).strict();

/**
 * POST /api/kpi/exclusions — leave a record out of someone's KPIs, with the
 * reason (an appraiser of that person). Months already signed keep their frozen figures.
 */
export async function POST(request: Request) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { userId, entityType, entityId, reason } (reason: at least 5 characters)." }, { status: 400 });
  const target = await loadTarget(viewer, parsed.data.userId);
  if (!target || !canAppraise(viewer, target)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const { userId, entityType, entityId, reason } = parsed.data;
  const existing = await prisma.kpiExclusion.findUnique({ where: { organizationId_userId_entityType_entityId: { organizationId: viewer.organizationId, userId, entityType, entityId } } });
  if (existing) return NextResponse.json({ error: "Already left out." }, { status: 409 });
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.kpiExclusion.create({ data: { organizationId: viewer.organizationId, userId, entityType, entityId, reason, createdById: viewer.id } });
    await tx.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: AUDIT.KPI_EXCLUSION_ADDED, entityType: "KpiExclusion", entityId: row.id, details: { label: `${target.displayName}: ${entityType} left out`, entityType, entityId, reason } } });
    return row;
  });
  return NextResponse.json(created, { status: 201 });
}
