import { IncidentTeam, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canReportIncidents, canViewIncidentQueue, requireSession } from "@/lib/api";
import { getIncidentSlaState } from "@/lib/incident-sla";
import { incidentLabel } from "@/lib/incident-ref";
import { linkAlarmToIncident } from "@/lib/nms/alarm-incidents";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

const incidentInclude = {
  asset: { select: { id: true, code: true, name: true, type: true, status: true } },
  device: { select: { id: true, name: true } },
  reportedBy: { select: { id: true, displayName: true, role: true } },
  assignedTo: { select: { id: true, displayName: true, role: true } },
  previousNoc: { select: { id: true, displayName: true, role: true } },
  previousEngineer: { select: { id: true, displayName: true, role: true } },
  region: { select: { id: true, name: true } },
  servingPop: { select: { id: true, code: true, name: true } },
  customers: {
    include: {
      customer: { select: { id: true, accountRef: true, name: true, phone: true, address: true } },
      updatedBy: { select: { id: true, displayName: true } },
    },
    orderBy: { customer: { name: "asc" as const } },
  },
} satisfies Prisma.IncidentInclude;

// An incident is about a map asset, a monitored device or customer(s): at least one (docs/p11-modules.md §6).
const createSchema = z.object({
  assetId: z.uuid().nullable().optional(),
  deviceId: z.uuid().nullable().optional(),
  regionId: z.uuid().nullable().optional(),
  servingPopId: z.uuid().nullable().optional(),
  customerIds: z.array(z.uuid()).max(100).default([]),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(5).max(5000),
  category: z.enum(["CABLE_DAMAGE", "POWER_FAILURE", "EQUIPMENT_FAILURE", "SERVICE_OUTAGE", "ACCESS_ISSUE", "SAFETY", "OTHER"]),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
  /** Opened from a monitoring alarm's Open incident button: the alarm is linked to it (docs/p13 T3). */
  alarmId: z.uuid().nullable().optional(),
}).refine((value) => new Set(value.customerIds).size === value.customerIds.length, {
  message: "Affected customers must be unique.",
  path: ["customerIds"],
}).refine((value) => !!value.assetId || !!value.deviceId || value.customerIds.length > 0, {
  message: "Choose a network asset, a monitored device or at least one affected customer.",
  path: ["assetId"],
});

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewIncidentQueue(session.role)) {
    return NextResponse.json({ error: "Your role cannot access the incident queue." }, { status: 403 });
  }
  const incidentWhere: Prisma.IncidentWhereInput = { organizationId: session.organizationId };
  if (session.role === "NOC_ENGINEER") incidentWhere.currentTeam = IncidentTeam.NOC;
  if (session.role === "ENGINEER") incidentWhere.assignedToId = session.id;
  const supportCanContactCustomers = canReportIncidents(session.role);

  const [incidents, users, customers, regions, pops, slaPolicy] = await Promise.all([
    prisma.incident.findMany({
      where: incidentWhere,
      include: incidentInclude,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    }),
    prisma.user.findMany({
      where: { organizationId: session.organizationId, isActive: true, role: { in: ["CUSTOMER_SUPPORT", "NOC_ENGINEER", "ENGINEER"] } },
      select: {
        id: true,
        displayName: true,
        role: true,
        incidentRegionCoverage: { select: { regionId: true } },
        incidentPopCoverage: { select: { popAssetId: true } },
      },
      orderBy: { displayName: "asc" },
    }),
    supportCanContactCustomers ? prisma.customer.findMany({
      where: { organizationId: session.organizationId, status: "ACTIVE" },
      select: { id: true, accountRef: true, name: true, phone: true, address: true },
      orderBy: { name: "asc" },
      take: 1000,
    }) : Promise.resolve([]),
    prisma.region.findMany({
      where: { organizationId: session.organizationId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.asset.findMany({
      where: { organizationId: session.organizationId, type: "POP" },
      select: { id: true, code: true, name: true, project: { select: { regionId: true } } },
      orderBy: { code: "asc" },
    }),
    prisma.incidentSlaPolicy.findUnique({
      where: { organizationId: session.organizationId },
      include: { targets: true },
    }),
  ]);
  const calculationPolicy = slaPolicy?.enabled && slaPolicy.timeZone && slaPolicy.startTime && slaPolicy.endTime
    ? { ...slaPolicy, timeZone: slaPolicy.timeZone, startTime: slaPolicy.startTime, endTime: slaPolicy.endTime }
    : null;

  // Monitored devices an incident can point at, when the organization has monitoring (docs/p11-modules.md §6).
  const devices = await hasModule(session.organizationId, "monitoring")
    ? await prisma.nmsDevice.findMany({ where: { organizationId: session.organizationId }, select: { id: true, name: true }, orderBy: { name: "asc" } })
    : [];

  return NextResponse.json({
    devices,
    incidents: incidents.map((incident) => ({
      ...(supportCanContactCustomers ? incident : ({
        ...incident,
        customers: incident.customers.map((link) => ({
          ...link,
          contactNotes: null,
          customer: { ...link.customer, phone: null, address: null },
        })),
      })),
      communications: [],
      sla: getIncidentSlaState(incident, calculationPolicy),
    })),
    users: users.map((user) => ({
      id: user.id,
      displayName: user.displayName,
      role: user.role,
      regionIds: user.incidentRegionCoverage.map(({ regionId }) => regionId),
      popIds: user.incidentPopCoverage.map(({ popAssetId }) => popAssetId),
    })),
    customers,
    regions,
    pops,
  });
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canReportIncidents(session.role)) {
    return NextResponse.json({ error: "Only Customer Support or an administrator can open incidents." }, { status: 403 });
  }
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Incident details are invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;

  const result = await prisma.$transaction(async (tx) => {
    const [asset, device, region, servingPop, customers] = await Promise.all([
      input.assetId ? tx.asset.findFirst({
        where: { id: input.assetId, organizationId: session.organizationId },
        select: { id: true, code: true, name: true },
      }) : null,
      input.deviceId ? tx.nmsDevice.findFirst({
        where: { id: input.deviceId, organizationId: session.organizationId },
        select: { id: true, name: true },
      }) : null,
      input.regionId ? tx.region.findFirst({
        where: { id: input.regionId, organizationId: session.organizationId },
        select: { id: true, name: true },
      }) : null,
      input.servingPopId ? tx.asset.findFirst({
        where: { id: input.servingPopId, organizationId: session.organizationId, type: "POP" },
        select: { id: true, code: true, name: true, project: { select: { regionId: true } } },
      }) : null,
      input.customerIds.length ? tx.customer.findMany({
        where: { id: { in: input.customerIds }, organizationId: session.organizationId, status: "ACTIVE" },
        select: { id: true, accountRef: true, name: true },
      }) : [],
    ]);
    if (input.assetId && !asset) return { kind: "ASSET_NOT_FOUND" as const };
    if (input.deviceId && !device) return { kind: "DEVICE_NOT_FOUND" as const };
    if (input.regionId && !region) return { kind: "REGION_NOT_FOUND" as const };
    if (input.servingPopId && !servingPop) return { kind: "POP_NOT_FOUND" as const };
    if (servingPop?.project?.regionId && region && servingPop.project.regionId !== region.id) return { kind: "POP_REGION_MISMATCH" as const };
    if (customers.length !== input.customerIds.length) return { kind: "CUSTOMERS_NOT_FOUND" as const };

    const incident = await tx.incident.create({
      data: {
        organizationId: session.organizationId,
        assetId: asset?.id ?? null,
        deviceId: device?.id ?? null,
        reportedById: session.id,
        regionId: region?.id ?? null,
        servingPopId: servingPop?.id ?? null,
        currentTeam: IncidentTeam.CUSTOMER_SUPPORT,
        title: input.title,
        description: input.description,
        category: input.category,
        severity: input.severity,
        customers: input.customerIds.length ? {
          create: input.customerIds.map((customerId) => ({ organizationId: session.organizationId, customerId })),
        } : undefined,
      },
      include: incidentInclude,
    });
    const label = incidentLabel(incident);
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "INCIDENT_REPORTED",
        entityType: "Incident",
        entityId: incident.id,
        details: {
          label,
          searchText: `${label} ${asset?.name ?? ""} ${device?.name ?? ""} ${incident.description} ${incident.category} ${incident.severity} ${region?.name ?? ""} ${servingPop?.name ?? ""} ${customers.map(({ name }) => name).join(" ")}`,
          changes: {
            status: { from: "—", to: "OPEN" },
            team: { from: "—", to: IncidentTeam.CUSTOMER_SUPPORT },
            region: { from: "—", to: region?.name ?? null },
            servingPop: { from: "—", to: servingPop?.code ?? null },
            affectedCustomers: { from: [], to: customers.map(({ accountRef, name }) => `${accountRef} · ${name}`) },
          },
        },
      },
    });
    return { kind: "CREATED" as const, incident };
  });

  if (result.kind === "ASSET_NOT_FOUND") return NextResponse.json({ error: "Asset not found in this organization." }, { status: 404 });
  if (result.kind === "DEVICE_NOT_FOUND") return NextResponse.json({ error: "Monitored device not found in this organization." }, { status: 404 });
  if (result.kind === "REGION_NOT_FOUND") return NextResponse.json({ error: "Region not found in this organization." }, { status: 404 });
  if (result.kind === "POP_NOT_FOUND") return NextResponse.json({ error: "Serving PoP not found in this organization." }, { status: 404 });
  if (result.kind === "POP_REGION_MISMATCH") return NextResponse.json({ error: "The serving PoP does not belong to the selected region." }, { status: 400 });
  if (result.kind === "CUSTOMERS_NOT_FOUND") return NextResponse.json({ error: "One or more affected customers are not active in this organization." }, { status: 404 });
  if (input.alarmId) await linkAlarmToIncident(session.organizationId, input.alarmId, result.incident.id, session.id);
  return NextResponse.json(result.incident, { status: 201 });
}
