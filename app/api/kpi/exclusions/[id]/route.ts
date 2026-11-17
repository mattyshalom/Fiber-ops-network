import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { canAppraise, requireKpi } from "@/lib/kpi/access";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** DELETE /api/kpi/exclusions/:id — count the record again. */
export async function DELETE(_request: Request, { params }: Context) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  const id = (await params).id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const exclusion = await prisma.kpiExclusion.findFirst({ where: { id, organizationId: viewer.organizationId }, include: { user: { select: { id: true, role: true, displayName: true, supervisorId: true } } } });
  if (!exclusion || !canAppraise(viewer, exclusion.user)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  await prisma.$transaction([
    prisma.kpiExclusion.delete({ where: { id } }),
    prisma.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: AUDIT.KPI_EXCLUSION_REMOVED, entityType: "KpiExclusion", entityId: id, details: { label: `${exclusion.user.displayName}: ${exclusion.entityType} counted again`, entityType: exclusion.entityType, entityId: exclusion.entityId } } }),
  ]);
  return NextResponse.json({ deleted: true });
}
