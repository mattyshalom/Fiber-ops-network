import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { alarmIncidentDraft, AlarmImpactError } from "@/lib/nms/alarm-incidents";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { canReportIncidents } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };

/**
 * GET /api/nms/alarms/:id/impact — for a port-down, device-down or PON alarm: the fibre and
 * customers behind it (docs/p7-nms.md §25), a ready incident draft for the incident form, and
 * the incident already linked to the alarm, if any (opened from it by hand or automatically,
 * docs/p13-operations-platform-plan.md T3).
 */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Alarm not found." }, { status: 404 });
  try {
    const { scope, impact, draft } = await alarmIncidentDraft(session.organizationId, id);
    const [incidentsOn, regions, alarm] = await Promise.all([
      hasModule(session.organizationId, "incidents"),
      prisma.region.findMany({ where: { organizationId: session.organizationId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.nmsAlarm.findUnique({ where: { id }, select: { incident: { select: { id: true, title: true, status: true, fromAlarm: true } } } }),
    ]);
    return NextResponse.json({
      scope,
      impact,
      incident: {
        canOpen: incidentsOn && canReportIncidents(session.role) && !alarm?.incident,
        reason: !incidentsOn ? null : alarm?.incident ? null : !canReportIncidents(session.role) ? "Only Customer Support or an administrator can open incidents." : null,
        linked: alarm?.incident ?? null,
        regions,
        draft,
      },
    });
  } catch (error) {
    if (error instanceof AlarmImpactError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
