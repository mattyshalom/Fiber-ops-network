import { IncidentStatus, IncidentTeam, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { canHandleEngineeringIncidents, canHandleNocIncidents, canReportIncidents, isAdminRole, requireSession } from "@/lib/api";
import { getIncidentSlaState } from "@/lib/incident-sla";
import { prisma } from "@/lib/prisma";

const teamLabels: Record<IncidentTeam, string> = {
  CUSTOMER_SUPPORT: "Customer Support",
  NOC: "NOC",
  ENGINEERING: "Engineering",
};

const portalSelect = {
  id: true,
  title: true,
  status: true,
  severity: true,
  category: true,
  currentTeam: true,
  assignedToId: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  closedAt: true,
  confirmationRound: true,
  asset: { select: { code: true, name: true } },
  device: { select: { name: true } },
  region: { select: { name: true } },
  servingPop: { select: { code: true } },
  assignedTo: { select: { displayName: true } },
  _count: { select: { customers: true } },
} satisfies Prisma.IncidentSelect;

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  const admin = isAdminRole(session.role);
  let team: IncidentTeam | null = null;
  if (canReportIncidents(session.role)) team = IncidentTeam.CUSTOMER_SUPPORT;
  else if (canHandleNocIncidents(session.role)) team = IncidentTeam.NOC;
  else if (canHandleEngineeringIncidents(session.role)) team = IncidentTeam.ENGINEERING;
  if (!team && !admin) {
    return NextResponse.json({ error: "Your role is not part of an incident department." }, { status: 403 });
  }

  const where: Prisma.IncidentWhereInput = {
    organizationId: session.organizationId,
    status: { not: IncidentStatus.CLOSED },
  };
  if (!admin && team) where.currentTeam = team;
  if (!admin && team === IncidentTeam.ENGINEERING) {
    const coverage = await prisma.user.findUnique({
      where: { id: session.id },
      select: {
        incidentRegionCoverage: { select: { regionId: true } },
        incidentPopCoverage: { select: { popAssetId: true } },
      },
    });
    const regionIds = coverage?.incidentRegionCoverage.map(({ regionId }) => regionId) ?? [];
    const popIds = coverage?.incidentPopCoverage.map(({ popAssetId }) => popAssetId) ?? [];
    where.OR = [
      { assignedToId: session.id },
      { status: IncidentStatus.OPEN, OR: [{ regionId: { in: regionIds } }, { servingPopId: { in: popIds } }] },
    ];
  }

  const [rows, slaPolicy] = await Promise.all([
    prisma.incident.findMany({ where, select: portalSelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 300 }),
    prisma.incidentSlaPolicy.findUnique({ where: { organizationId: session.organizationId }, include: { targets: true } }),
  ]);
  const policy = slaPolicy?.enabled && slaPolicy.timeZone && slaPolicy.startTime && slaPolicy.endTime
    ? { ...slaPolicy, timeZone: slaPolicy.timeZone, startTime: slaPolicy.startTime, endTime: slaPolicy.endTime }
    : null;

  const items = rows.map(({ _count, ...incident }) => {
    const mine = incident.assignedToId === session.id;
    const claimable = !admin && !mine
      && (incident.currentTeam === IncidentTeam.CUSTOMER_SUPPORT || incident.status === IncidentStatus.OPEN);
    return {
      ...incident,
      customerCount: _count.customers,
      mine,
      claimable,
      teamLabel: teamLabels[incident.currentTeam],
      sla: getIncidentSlaState(incident, policy),
    };
  });

  return NextResponse.json({
    departmentLabel: admin ? "All departments" : teamLabels[team!],
    canClaim: !admin,
    items,
  });
}
