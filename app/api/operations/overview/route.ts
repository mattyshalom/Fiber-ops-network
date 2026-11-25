import { IncidentStatus, IncidentTeam, Prisma, SurveyStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { canReviewSurveys, canViewIncidentQueue, isAdminRole, requireSession } from "@/lib/api";
import { getIncidentSlaState } from "@/lib/incident-sla";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

function monthKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(key: string) {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, (m || 1) - 1, 1));
  return d.toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

function lastNMonthKeys(n: number) {
  const keys: string[] = [];
  const now = new Date();
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(monthKey(d));
  }
  return keys;
}

function auditLabel(details: Prisma.JsonValue) {
  if (details && typeof details === "object" && !Array.isArray(details) && typeof details.label === "string") {
    return details.label;
  }
  return "Operational activity";
}

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  // Only the organization's modules count (docs/p11-modules.md §6): incidents and fieldwork (network).
  const [incidentsOn, networkOn] = await Promise.all([hasModule(session.organizationId, "incidents"), hasModule(session.organizationId, "network")]);
  const incidentAccess = incidentsOn && canViewIncidentQueue(session.role);
  const incidentWhere: Prisma.IncidentWhereInput = { organizationId: session.organizationId };
  if (session.role === "NOC_ENGINEER") incidentWhere.currentTeam = IncidentTeam.NOC;
  if (session.role === "ENGINEER") incidentWhere.assignedToId = session.id;
  if (!incidentAccess) incidentWhere.id = { in: [] };

  const surveyWhere: Prisma.AssetSurveyWhereInput = { organizationId: session.organizationId };
  if (!canReviewSurveys(session.role)) surveyWhere.assignedToId = session.id;
  if (!networkOn) surveyWhere.id = { in: [] };

  const monthWindowStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 5, 1));
  const [incidentGroups, oldestIncidents, surveyGroups, activeSurveys, slaPolicy, newCables, newInstallsRaw, recentIncidentsForDowntime] = await Promise.all([
    incidentAccess ? prisma.incident.groupBy({
      by: ["currentTeam", "status"],
      where: incidentWhere,
      _count: { _all: true },
    }) : Promise.resolve([]),
    incidentAccess ? prisma.incident.findMany({
      where: {
        ...incidentWhere,
        status: { notIn: [IncidentStatus.CLOSED, IncidentStatus.RESOLVED] },
      },
      select: {
        id: true,
        title: true,
        status: true,
        currentTeam: true,
        severity: true,
        createdAt: true,
        updatedAt: true,
        assignedTo: { select: { displayName: true } },
        asset: { select: { code: true, name: true } },
        device: { select: { name: true } },
        region: { select: { name: true } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 6,
    }) : Promise.resolve([]),
    prisma.assetSurvey.groupBy({
      by: ["status"],
      where: surveyWhere,
      _count: { _all: true },
    }),
    prisma.assetSurvey.findMany({
      where: {
        ...surveyWhere,
        status: { in: [SurveyStatus.ASSIGNED, SurveyStatus.IN_PROGRESS, SurveyStatus.SUBMITTED, SurveyStatus.NEEDS_ATTENTION] },
      },
      select: {
        id: true,
        title: true,
        status: true,
        updatedAt: true,
        assignedTo: { select: { displayName: true } },
        asset: { select: { code: true, name: true } },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: 5,
    }),
    incidentAccess ? prisma.incidentSlaPolicy.findUnique({
      where: { organizationId: session.organizationId },
      include: { targets: true },
    }) : Promise.resolve(null),
    prisma.asset.findMany({
      where: { organizationId: session.organizationId, type: "CABLE", createdAt: { gte: monthWindowStart } },
      select: { createdAt: true },
    }),
    prisma.customer.findMany({
      where: { organizationId: session.organizationId, createdAt: { gte: monthWindowStart } },
      select: { createdAt: true },
    }),
    incidentAccess ? prisma.incident.findMany({
      where: incidentWhere,
      select: {
        id: true,
        createdAt: true,
        resolvedAt: true,
        closedAt: true,
        status: true,
        assetId: true,
        asset: { select: { code: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    }) : Promise.resolve([]),
  ]);
  const calculationPolicy = slaPolicy?.enabled && slaPolicy.timeZone && slaPolicy.startTime && slaPolicy.endTime
    ? { ...slaPolicy, timeZone: slaPolicy.timeZone, startTime: slaPolicy.startTime, endTime: slaPolicy.endTime }
    : null;
  const slaNow = new Date();
  const overdueIncidents = calculationPolicy ? (await prisma.incident.findMany({
    where: { ...incidentWhere, closedAt: null },
    select: {
      id: true,
      title: true,
      severity: true,
      status: true,
      currentTeam: true,
      createdAt: true,
      closedAt: true,
      asset: { select: { code: true, name: true } },
      device: { select: { name: true } },
      region: { select: { name: true } },
    },
  })).flatMap((incident) => {
    const sla = getIncidentSlaState(incident, calculationPolicy, slaNow);
    return sla?.overdue ? [{ ...incident, sla }] : [];
  }).sort((a, b) => b.sla.elapsedMinutes - b.sla.targetMinutes - (a.sla.elapsedMinutes - a.sla.targetMinutes)) : [];

  const visibleIncidentIds = oldestIncidents.map(({ id }) => id);
  const activityWhere: Prisma.AuditEventWhereInput = {
    organizationId: session.organizationId,
    OR: [
      { entityType: "Asset" },
      ...(incidentAccess ? [{
        entityType: "Incident",
        ...(!isAdminRole(session.role) && session.role !== "CUSTOMER_SUPPORT" ? { actorId: session.id } : {}),
      }] : []),
      canReviewSurveys(session.role)
        ? { entityType: "AssetSurvey" }
        : { entityType: "AssetSurvey", actorId: session.id },
      ...(incidentAccess && visibleIncidentIds.length ? [{ entityType: "Incident", entityId: { in: visibleIncidentIds } }] : []),
      ...(isAdminRole(session.role) ? [{ entityType: "User" }] : []),
    ],
  };
  const activity = await prisma.auditEvent.findMany({
    where: activityWhere,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 8,
    select: {
      id: true,
      action: true,
      entityType: true,
      createdAt: true,
      details: true,
      actor: { select: { displayName: true } },
    },
  });

  const countFor = (predicate: (group: (typeof incidentGroups)[number]) => boolean) =>
    incidentGroups.reduce((total, group) => total + (predicate(group) ? group._count._all : 0), 0);
  const isActiveStatus = (status: IncidentStatus) => status !== IncidentStatus.CLOSED && status !== IncidentStatus.RESOLVED;
  const surveyCountFor = (status: SurveyStatus) =>
    surveyGroups.find((group) => group.status === status)?._count._all ?? 0;

  return NextResponse.json({
    incidentAccess,
    surveyAccess: networkOn,
    incidentSummary: {
      active: countFor(({ status }) => isActiveStatus(status)),
      noc: countFor(({ currentTeam, status }) => currentTeam === IncidentTeam.NOC && isActiveStatus(status)),
      engineering: countFor(({ currentTeam, status }) => currentTeam === IncidentTeam.ENGINEERING && isActiveStatus(status)),
      awaitingCustomer: countFor(({ status }) => status === IncidentStatus.AWAITING_CUSTOMER),
    },
    oldestIncidents,
    slaSummary: {
      enabled: Boolean(calculationPolicy),
      overdueCount: overdueIncidents.length,
      overdueIncidents,
    },
    surveySummary: {
      assigned: surveyCountFor(SurveyStatus.ASSIGNED),
      inProgress: surveyCountFor(SurveyStatus.IN_PROGRESS),
      submitted: surveyCountFor(SurveyStatus.SUBMITTED),
      needsAttention: surveyCountFor(SurveyStatus.NEEDS_ATTENTION),
    },
    activeSurveys,
    activity: activity.map((event) => ({
      id: event.id,
      action: event.action,
      entityType: event.entityType,
      label: auditLabel(event.details),
      createdAt: event.createdAt,
      actor: event.actor?.displayName ?? "System",
    })),
  });
}
