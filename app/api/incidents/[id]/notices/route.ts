import { IncidentTeam, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canReportIncidents, canViewIncidentQueue, requireSession } from "@/lib/api";
import { incidentNotices, notifyNow } from "@/lib/billing/outage";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Outage notices for an incident (docs/p9-billing.md §21): what the affected
 * customers were told. Customer Support and administrators can send it now or
 * turn it off for this incident.
 */
async function findIncident(id: string, session: { organizationId: string; role: string; id: string }) {
  if (!z.uuid().safeParse(id).success) return null;
  const where: Prisma.IncidentWhereInput = { id, organizationId: session.organizationId };
  if (session.role === "NOC_ENGINEER") where.currentTeam = IncidentTeam.NOC;
  if (session.role === "ENGINEER") where.assignedToId = session.id;
  return prisma.incident.findFirst({ where, select: { id: true, customerNoticesOff: true } });
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewIncidentQueue(session.role)) return NextResponse.json({ error: "Your role cannot access the incident queue." }, { status: 403 });
  if (!(await hasModule(session.organizationId, "subscribers"))) return NextResponse.json({ available: false });
  const incident = await findIncident((await context.params).id, session);
  if (!incident) return NextResponse.json({ error: "Incident not found." }, { status: 404 });
  return NextResponse.json({ available: true, canAct: canReportIncidents(session.role), ...(await incidentNotices(session.organizationId, incident.id)) });
}

const schema = z.object({ action: z.enum(["notify", "off", "on"]) });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canReportIncidents(session.role)) return NextResponse.json({ error: "Only Customer Support and administrators can message customers." }, { status: 403 });
  if (!(await hasModule(session.organizationId, "subscribers"))) return NextResponse.json({ error: "Customer messages are not enabled." }, { status: 404 });
  const incident = await findIncident((await context.params).id, session);
  if (!incident) return NextResponse.json({ error: "Incident not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose notify, off or on." }, { status: 400 });
  const audit = (action: string, label: string, details: Record<string, unknown> = {}) => prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action, entityType: "Incident", entityId: incident.id, details: { label, ...details } as Prisma.InputJsonValue } });

  if (parsed.data.action === "notify") {
    if (incident.customerNoticesOff) return NextResponse.json({ error: "Customer messages are turned off for this incident. Turn them on first." }, { status: 400 });
    const r = await notifyNow(session.organizationId, incident.id, session.id);
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: r.status });
    await audit("OUTAGE_NOTICE_SENT", `Affected customers notified (${r.queued})`, { queued: r.queued, already: r.already });
  } else {
    const off = parsed.data.action === "off";
    await prisma.$transaction([
      prisma.incident.update({ where: { id: incident.id }, data: { customerNoticesOff: off } }),
      // Turning off also stops what is still waiting to go out.
      ...(off ? [prisma.outageNotice.updateMany({ where: { incidentId: incident.id, status: "PENDING" }, data: { status: "NOT_SENT", detail: "Turned off for this incident" } })] : []),
    ]);
    await audit(off ? "OUTAGE_NOTICES_OFF" : "OUTAGE_NOTICES_ON", off ? "Customer messages turned off for this incident" : "Customer messages turned on for this incident");
  }
  return NextResponse.json({ available: true, canAct: true, ...(await incidentNotices(session.organizationId, incident.id)) });
}
