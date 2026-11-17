import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { requireKpi } from "@/lib/kpi/access";
import { loadTarget } from "@/lib/kpi/service";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

type Context = { params: Promise<{ userId: string }> };
const schema = z.object({ supervisorId: z.string().uuid().nullable() }).strict();

/**
 * PUT /api/kpi/people/:userId/supervisor { supervisorId | null } — administrators put a
 * field engineer in a field supervisor's team (who appraises them, whose team figures they count toward).
 */
export async function PUT(request: Request, { params }: Context) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  if (!isAdminRole(viewer.role)) return NextResponse.json({ error: "Only an administrator can change teams." }, { status: 403 });
  const target = await loadTarget(viewer, (await params).userId);
  if (!target) return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (target.role !== "ENGINEER") return NextResponse.json({ error: "Only field engineers are placed in a supervisor's team." }, { status: 409 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { supervisorId } (or null)." }, { status: 400 });
  const { supervisorId } = parsed.data;
  const supervisor = supervisorId ? await prisma.user.findFirst({ where: { id: supervisorId, organizationId: viewer.organizationId, role: "FIELD_SUPERVISOR", isActive: true }, select: { id: true, displayName: true } }) : null;
  if (supervisorId && !supervisor) return NextResponse.json({ error: "Choose an active field supervisor." }, { status: 400 });
  await prisma.$transaction([
    prisma.user.update({ where: { id: target.id }, data: { supervisorId } }),
    prisma.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: AUDIT.KPI_SUPERVISOR_CHANGED, entityType: "User", entityId: target.id, details: { label: `${target.displayName}: ${supervisor ? `team of ${supervisor.displayName}` : "no supervisor"}`, from: target.supervisorId, to: supervisorId } } }),
  ]);
  return NextResponse.json({ supervisorId });
}
