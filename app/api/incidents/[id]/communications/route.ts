import { IncidentTeam, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canReportIncidents, canViewIncidentQueue, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewIncidentQueue(session.role)) {
    return NextResponse.json({ error: "Your role cannot access the incident queue." }, { status: 403 });
  }

  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Incident ID is invalid." }, { status: 400 });
  const incidentWhere: Prisma.IncidentWhereInput = { id, organizationId: session.organizationId };
  if (session.role === "NOC_ENGINEER") incidentWhere.currentTeam = IncidentTeam.NOC;
  if (session.role === "ENGINEER") incidentWhere.assignedToId = session.id;
  const incident = await prisma.incident.findFirst({
    where: incidentWhere,
    select: { id: true },
  });
  if (!incident) return NextResponse.json({ error: "Incident not found." }, { status: 404 });

  const communications = await prisma.incidentCommunication.findMany({
    where: { organizationId: session.organizationId, incidentId: incident.id },
    include: {
      customer: { select: { id: true, accountRef: true, name: true } },
      actor: { select: { id: true, displayName: true } },
    },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    take: 50,
  });
  return NextResponse.json({
    communications: canReportIncidents(session.role)
      ? communications
      : communications.map((communication) => ({ ...communication, notes: null })),
  });
}
