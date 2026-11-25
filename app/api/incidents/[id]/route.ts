import {
  IncidentCommunicationChannel,
  IncidentCommunicationDirection,
  IncidentCommunicationOutcome,
  IncidentCustomerStatus,
  IncidentStatus,
  IncidentTeam,
  Prisma,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  canHandleEngineeringIncidents,
  canHandleNocIncidents,
  canReportIncidents,
  isAdminRole,
  requireSession,
} from "@/lib/api";
import { customerStatusCommunicationOutcome } from "@/lib/incident-communications";
import { incidentLabel } from "@/lib/incident-ref";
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
  communications: {
    include: {
      customer: { select: { id: true, accountRef: true, name: true } },
      actor: { select: { id: true, displayName: true } },
    },
    orderBy: [{ occurredAt: "desc" as const }, { id: "desc" as const }],
    take: 50,
  },
} satisfies Prisma.IncidentInclude;

type IncidentRecord = Prisma.IncidentGetPayload<{ include: typeof incidentInclude }>;

function redactCustomerContacts(incident: IncidentRecord, canContactCustomers: boolean) {
  if (canContactCustomers) return incident;
  return {
    ...incident,
    customers: incident.customers.map((link) => ({
      ...link,
      contactNotes: null,
      customer: { ...link.customer, phone: null, address: null },
    })),
    communications: incident.communications.map((communication) => ({
      ...communication,
      notes: null,
    })),
  };
}

const updateSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SEND_TO_NOC"), version: z.number().int().positive(), assignedToId: z.uuid() }),
  z.object({ action: z.literal("DISPATCH_ENGINEER"), version: z.number().int().positive(), assignedToId: z.uuid() }),
  z.object({ action: z.literal("CLAIM"), version: z.number().int().positive() }),
  z.object({ action: z.literal("ACKNOWLEDGE"), version: z.number().int().positive() }),
  z.object({ action: z.literal("START"), version: z.number().int().positive() }),
  z.object({
    action: z.literal("UPDATE"),
    version: z.number().int().positive(),
    title: z.string().trim().min(3).max(160).optional(),
    description: z.string().trim().min(5).max(5000).optional(),
    category: z.enum(["CABLE_DAMAGE", "POWER_FAILURE", "EQUIPMENT_FAILURE", "SERVICE_OUTAGE", "ACCESS_ISSUE", "SAFETY", "OTHER"]).optional(),
    severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  }).refine((value) => Object.keys(value).some((key) => key !== "action" && key !== "version"), "Provide at least one incident field to update."),
  z.object({ action: z.literal("NOC_RESOLVE"), version: z.number().int().positive(), resolutionNotes: z.string().trim().min(3).max(5000) }),
  z.object({ action: z.literal("RESOLVE"), version: z.number().int().positive(), resolutionNotes: z.string().trim().min(3).max(5000) }),
  z.object({ action: z.literal("ADD_CUSTOMERS"), version: z.number().int().positive(), customerIds: z.array(z.uuid()).min(1).max(100) })
    .refine((value) => new Set(value.customerIds).size === value.customerIds.length, "Affected customers must be unique."),
  z.object({
    action: z.literal("UPDATE_CUSTOMER"),
    version: z.number().int().positive(),
    customerId: z.uuid(),
    status: z.enum(["WORKING", "STILL_DOWN", "NO_RESPONSE"]),
    channel: z.nativeEnum(IncidentCommunicationChannel).default(IncidentCommunicationChannel.PHONE),
    direction: z.nativeEnum(IncidentCommunicationDirection).default(IncidentCommunicationDirection.OUTBOUND),
    contactNotes: z.string().trim().max(1000).nullable().optional(),
  }),
  z.object({
    action: z.literal("LOG_CONTACT"),
    version: z.number().int().positive(),
    customerId: z.uuid().nullable().optional(),
    channel: z.nativeEnum(IncidentCommunicationChannel),
    direction: z.nativeEnum(IncidentCommunicationDirection),
    outcome: z.enum(["ATTEMPTED", "NO_ANSWER", "LEFT_MESSAGE", "REACHED", "FOLLOW_UP_REQUESTED"]),
    notes: z.string().trim().max(1000).nullable().optional(),
  }),
]);

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Incident ID is invalid." }, { status: 400 });
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Incident update is invalid.", issues: parsed.error.issues }, { status: 400 });
  }

  const transaction = prisma.$transaction(async (tx) => {
    const incident = await tx.incident.findFirst({
      where: { id, organizationId: session.organizationId },
      include: incidentInclude,
    });
    if (!incident) return { kind: "NOT_FOUND" as const };
    if (incident.version !== parsed.data.version) return { kind: "CONFLICT" as const };

    const action = parsed.data.action;
    const admin = isAdminRole(session.role);
    const data: Prisma.IncidentUncheckedUpdateManyInput = { version: { increment: 1 } };
    const changes: Record<string, { from: string | null | string[]; to: string | null | string[] }> = {};
    let customerUpdate: {
      customerId: string;
      status: IncidentCustomerStatus;
      contactNotes: string | null;
    } | null = null;
    let communicationToCreate: {
      customerId: string | null;
      channel: IncidentCommunicationChannel;
      direction: IncidentCommunicationDirection;
      outcome: IncidentCommunicationOutcome;
      notes: string | null;
    } | null = null;
    let customersToAdd: { id: string; accountRef: string; name: string }[] = [];
    let auditAction = "";

    if (action === "SEND_TO_NOC") {
      if (!admin && !canReportIncidents(session.role)) return { kind: "FORBIDDEN" as const };
      if (incident.currentTeam !== IncidentTeam.CUSTOMER_SUPPORT || incident.status !== IncidentStatus.OPEN) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      const noc = await tx.user.findFirst({
        where: { id: parsed.data.assignedToId, organizationId: session.organizationId, role: "NOC_ENGINEER", isActive: true },
        select: { id: true, displayName: true },
      });
      if (!noc) return { kind: "NOC_NOT_FOUND" as const };
      data.currentTeam = IncidentTeam.NOC;
      data.assignedToId = noc.id;
      data.previousNocId = noc.id;
      changes.team = { from: incident.currentTeam, to: IncidentTeam.NOC };
      changes.assignee = { from: incident.assignedTo?.displayName ?? null, to: noc.displayName };
      auditAction = "INCIDENT_SENT_TO_NOC";
    } else if (action === "DISPATCH_ENGINEER") {
      if (!admin && (!canHandleNocIncidents(session.role) || (incident.assignedToId && incident.assignedToId !== session.id))) {
        return { kind: "FORBIDDEN" as const };
      }
      if (incident.currentTeam !== IncidentTeam.NOC || incident.status !== IncidentStatus.OPEN) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      const engineer = await tx.user.findFirst({
        where: {
          id: parsed.data.assignedToId,
          organizationId: session.organizationId,
          role: "ENGINEER",
          isActive: true,
          OR: [
            ...(incident.regionId ? [{ incidentRegionCoverage: { some: { regionId: incident.regionId } } }] : []),
            ...(incident.servingPopId ? [{ incidentPopCoverage: { some: { popAssetId: incident.servingPopId } } }] : []),
          ],
        },
        select: { id: true, displayName: true },
      });
      if (!engineer) return { kind: "ENGINEER_NOT_COVERED" as const };
      data.currentTeam = IncidentTeam.ENGINEERING;
      data.assignedToId = engineer.id;
      data.previousNocId = incident.assignedToId ?? session.id;
      data.previousEngineerId = engineer.id;
      changes.team = { from: incident.currentTeam, to: IncidentTeam.ENGINEERING };
      changes.assignee = { from: incident.assignedTo?.displayName ?? null, to: engineer.displayName };
      auditAction = "INCIDENT_SENT_TO_ENGINEERING";
    } else if (action === "CLAIM") {
      const team = incident.currentTeam;
      const allowed = (team === IncidentTeam.CUSTOMER_SUPPORT && canReportIncidents(session.role))
        || (team === IncidentTeam.NOC && canHandleNocIncidents(session.role))
        || (team === IncidentTeam.ENGINEERING && canHandleEngineeringIncidents(session.role));
      if (!allowed || session.role === "ORG_ADMIN" || session.role === "PLATFORM_ADMIN") return { kind: "FORBIDDEN" as const };
      if (incident.status === IncidentStatus.CLOSED) return { kind: "INVALID_TRANSITION" as const };
      if (team !== IncidentTeam.CUSTOMER_SUPPORT && incident.status !== IncidentStatus.OPEN) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      if (incident.assignedToId === session.id) return { kind: "INVALID_TRANSITION" as const };
      if (team === IncidentTeam.ENGINEERING) {
        const covered = await tx.user.count({
          where: {
            id: session.id,
            OR: [
              ...(incident.regionId ? [{ incidentRegionCoverage: { some: { regionId: incident.regionId } } }] : []),
              ...(incident.servingPopId ? [{ incidentPopCoverage: { some: { popAssetId: incident.servingPopId } } }] : []),
            ],
          },
        });
        if (!covered) return { kind: "FORBIDDEN" as const };
        data.previousEngineerId = session.id;
      }
      if (team === IncidentTeam.NOC) data.previousNocId = session.id;
      data.assignedToId = session.id;
      changes.assignee = { from: incident.assignedTo?.displayName ?? null, to: session.name };
      auditAction = "INCIDENT_CLAIMED";
    } else if (action === "ACKNOWLEDGE" || action === "START" || action === "RESOLVE") {
      if (!admin && (!canHandleEngineeringIncidents(session.role) || incident.assignedToId !== session.id)) {
        return { kind: "FORBIDDEN" as const };
      }
      if (incident.currentTeam !== IncidentTeam.ENGINEERING) return { kind: "INVALID_TRANSITION" as const };
      if (action === "ACKNOWLEDGE") {
        if (incident.status !== IncidentStatus.OPEN) return { kind: "INVALID_TRANSITION" as const };
        data.status = IncidentStatus.ACKNOWLEDGED;
        data.acknowledgedAt = new Date();
        changes.status = { from: incident.status, to: IncidentStatus.ACKNOWLEDGED };
        auditAction = "INCIDENT_ACKNOWLEDGED";
      } else if (action === "START") {
        if (incident.status !== IncidentStatus.ACKNOWLEDGED) return { kind: "INVALID_TRANSITION" as const };
        data.status = IncidentStatus.IN_PROGRESS;
        changes.status = { from: incident.status, to: IncidentStatus.IN_PROGRESS };
        auditAction = "INCIDENT_STARTED";
      } else {
        if (incident.status !== IncidentStatus.IN_PROGRESS) return { kind: "INVALID_TRANSITION" as const };
        data.status = IncidentStatus.AWAITING_CUSTOMER;
        data.currentTeam = IncidentTeam.CUSTOMER_SUPPORT;
        data.assignedToId = null;
        data.resolutionNotes = parsed.data.resolutionNotes;
        data.resolvedAt = new Date();
        data.closedAt = null;
        changes.status = { from: incident.status, to: IncidentStatus.AWAITING_CUSTOMER };
        changes.team = { from: incident.currentTeam, to: IncidentTeam.CUSTOMER_SUPPORT };
        changes.assignee = { from: incident.assignedTo?.displayName ?? null, to: null };
        changes.resolutionNotes = { from: incident.resolutionNotes, to: parsed.data.resolutionNotes };
        auditAction = "INCIDENT_ENGINEER_RESOLVED";
      }
    } else if (action === "NOC_RESOLVE") {
      if (!admin && (!canHandleNocIncidents(session.role) || (incident.assignedToId && incident.assignedToId !== session.id))) {
        return { kind: "FORBIDDEN" as const };
      }
      if (incident.currentTeam !== IncidentTeam.NOC || incident.status !== IncidentStatus.OPEN) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      data.status = IncidentStatus.AWAITING_CUSTOMER;
      data.currentTeam = IncidentTeam.CUSTOMER_SUPPORT;
      data.assignedToId = null;
      data.resolutionNotes = parsed.data.resolutionNotes;
      data.resolvedAt = new Date();
      data.closedAt = null;
      data.previousNocId = incident.assignedToId ?? session.id;
      changes.status = { from: incident.status, to: IncidentStatus.AWAITING_CUSTOMER };
      changes.team = { from: incident.currentTeam, to: IncidentTeam.CUSTOMER_SUPPORT };
      changes.assignee = { from: incident.assignedTo?.displayName ?? null, to: null };
      changes.resolutionNotes = { from: incident.resolutionNotes, to: parsed.data.resolutionNotes };
      auditAction = "INCIDENT_NOC_RESOLVED";
    } else if (action === "UPDATE") {
      if (!admin && (!canReportIncidents(session.role) || incident.currentTeam !== IncidentTeam.CUSTOMER_SUPPORT)) {
        return { kind: "FORBIDDEN" as const };
      }
      if (incident.status !== IncidentStatus.OPEN && incident.status !== IncidentStatus.AWAITING_CUSTOMER) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      for (const field of ["title", "description", "category", "severity"] as const) {
        const nextValue = parsed.data[field];
        if (nextValue !== undefined && nextValue !== incident[field]) {
          data[field] = nextValue;
          changes[field] = { from: incident[field], to: nextValue };
        }
      }
      auditAction = "INCIDENT_UPDATED";
    } else if (action === "ADD_CUSTOMERS") {
      if (!admin && (!canReportIncidents(session.role) || incident.currentTeam !== IncidentTeam.CUSTOMER_SUPPORT)) {
        return { kind: "FORBIDDEN" as const };
      }
      if (incident.status !== IncidentStatus.OPEN && incident.status !== IncidentStatus.AWAITING_CUSTOMER) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      const customers = await tx.customer.findMany({
        where: { id: { in: parsed.data.customerIds }, organizationId: session.organizationId, status: "ACTIVE" },
        select: { id: true, accountRef: true, name: true },
      });
      if (customers.length !== parsed.data.customerIds.length) return { kind: "CUSTOMERS_NOT_FOUND" as const };
      const existingIds = new Set(incident.customers.map(({ customerId }) => customerId));
      if (customers.some(({ id: customerId }) => existingIds.has(customerId))) return { kind: "DUPLICATE_CUSTOMER" as const };
      customersToAdd = customers;
      changes.customers = { from: [], to: customers.map(({ accountRef, name }) => `${accountRef} · ${name}`) };
      auditAction = "INCIDENT_CUSTOMERS_ADDED";
    } else if (action === "UPDATE_CUSTOMER") {
      const customerInput = parsed.data;
      if (customerInput.action !== "UPDATE_CUSTOMER") return { kind: "INVALID_TRANSITION" as const };
      if (!admin && (!canReportIncidents(session.role) || incident.currentTeam !== IncidentTeam.CUSTOMER_SUPPORT)) {
        return { kind: "FORBIDDEN" as const };
      }
      if (incident.status !== IncidentStatus.AWAITING_CUSTOMER) return { kind: "INVALID_TRANSITION" as const };
      const customerLink = incident.customers.find(({ customerId }) => customerId === customerInput.customerId);
      if (!customerLink) return { kind: "CUSTOMER_NOT_LINKED" as const };
      const nextStatus = customerInput.status as IncidentCustomerStatus;
      const nextNotes = customerInput.contactNotes?.trim() || null;
      customerUpdate = { customerId: customerInput.customerId, status: nextStatus, contactNotes: nextNotes };
      const customerLabel = `${customerLink.customer.accountRef} · ${customerLink.customer.name}`;
      changes.customerOutcome = { from: customerLink.status, to: nextStatus };
      changes.customer = { from: null, to: customerLabel };
      changes.contactNotes = { from: customerLink.contactNotes, to: nextNotes };
      auditAction = "INCIDENT_CUSTOMER_CONFIRMED";
      communicationToCreate = {
        customerId: customerInput.customerId,
        channel: customerInput.channel,
        direction: customerInput.direction,
        outcome: customerStatusCommunicationOutcome(customerInput.status),
        notes: nextNotes,
      };

      if (nextStatus === IncidentCustomerStatus.STILL_DOWN) {
        const targetTeam = incident.previousEngineerId ? IncidentTeam.ENGINEERING : IncidentTeam.NOC;
        const targetId = incident.previousEngineerId ?? incident.previousNocId;
        const target = targetId ? await tx.user.findFirst({
          where: { id: targetId, organizationId: session.organizationId },
          select: { id: true, displayName: true, role: true, isActive: true },
        }) : null;
        const validEngineer = targetTeam !== IncidentTeam.ENGINEERING || (target?.role === "ENGINEER" && target.isActive);
        const validNoc = targetTeam !== IncidentTeam.NOC || (target?.role === "NOC_ENGINEER" && target.isActive);
        const actualTeam = validEngineer && validNoc ? targetTeam : IncidentTeam.NOC;
        const actualTarget = actualTeam === targetTeam ? target : null;
        data.status = IncidentStatus.OPEN;
        data.currentTeam = actualTeam;
        data.assignedToId = actualTarget?.id ?? null;
        data.acknowledgedAt = null;
        data.resolvedAt = null;
        data.closedAt = null;
        data.resolutionNotes = null;
        data.confirmationRound = { increment: 1 };
        changes.status = { from: incident.status, to: IncidentStatus.OPEN };
        changes.team = { from: incident.currentTeam, to: actualTeam };
        changes.assignee = { from: null, to: actualTarget?.displayName ?? null };
        auditAction = "INCIDENT_REOPENED";
      } else if (nextStatus === IncidentCustomerStatus.WORKING) {
        const otherCustomers = await tx.incidentCustomer.findMany({
          where: {
            incidentId: incident.id,
            customerId: { not: customerInput.customerId },
            confirmationRound: incident.confirmationRound,
          },
          select: { status: true },
        });
        if (incident.customers.some(({ confirmationRound }) => confirmationRound === incident.confirmationRound)
          && otherCustomers.length === incident.customers.filter(({ confirmationRound }) => confirmationRound === incident.confirmationRound).length - 1
          && otherCustomers.every(({ status }) => status === IncidentCustomerStatus.WORKING)) {
          data.status = IncidentStatus.CLOSED;
          data.closedAt = new Date();
          changes.status = { from: incident.status, to: IncidentStatus.CLOSED };
          auditAction = "INCIDENT_CLOSED_BY_CUSTOMER_CONFIRMATION";
        }
      }
    } else if (action === "LOG_CONTACT") {
      if (!admin && (!canReportIncidents(session.role) || incident.currentTeam !== IncidentTeam.CUSTOMER_SUPPORT)) {
        return { kind: "FORBIDDEN" as const };
      }
      if ((incident.status !== IncidentStatus.OPEN && incident.status !== IncidentStatus.AWAITING_CUSTOMER)
        || incident.currentTeam !== IncidentTeam.CUSTOMER_SUPPORT) {
        return { kind: "INVALID_TRANSITION" as const };
      }
      const contact = parsed.data;
      if (contact.action !== "LOG_CONTACT") return { kind: "INVALID_TRANSITION" as const };
      const customerLink = contact.customerId
        ? incident.customers.find(({ customerId }) => customerId === contact.customerId)
        : null;
      if (contact.customerId && !customerLink) return { kind: "CUSTOMER_NOT_LINKED" as const };
      communicationToCreate = {
        customerId: contact.customerId ?? null,
        channel: contact.channel,
        direction: contact.direction,
        outcome: contact.outcome,
        notes: contact.notes?.trim() || null,
      };
      changes.communication = {
        from: null,
        to: `${contact.channel} ${contact.direction} ${contact.outcome}${customerLink ? ` ${customerLink.customer.accountRef}` : ""}`,
      };
      auditAction = "INCIDENT_CUSTOMER_CONTACT_LOGGED";
    } else {
      return { kind: "INVALID_TRANSITION" as const };
    }

    if (Object.keys(changes).length === 0) return { kind: "UNCHANGED" as const, incident };
    const updated = await tx.incident.updateMany({
      where: {
        id,
        organizationId: session.organizationId,
        version: parsed.data.version,
        status: incident.status,
        currentTeam: incident.currentTeam,
      },
      data,
    });
    if (updated.count !== 1) return { kind: "CONFLICT" as const };

    if (customerUpdate) {
      await tx.incidentCustomer.update({
        where: { incidentId_customerId: { incidentId: incident.id, customerId: customerUpdate.customerId } },
        data: {
          status: customerUpdate.status,
          contactNotes: customerUpdate.contactNotes,
          contactedAt: new Date(),
          updatedById: session.id,
          confirmationRound: incident.confirmationRound,
        },
      });
    }
    if (communicationToCreate) {
      await tx.incidentCommunication.create({
        data: {
          organizationId: session.organizationId,
          incidentId: incident.id,
          confirmationRound: incident.confirmationRound,
          actorId: session.id,
          ...communicationToCreate,
        },
      });
    }
    if (customersToAdd.length) {
      await tx.incidentCustomer.createMany({
        data: customersToAdd.map(({ id: customerId }) => ({
          organizationId: session.organizationId,
          incidentId: incident.id,
          customerId,
          confirmationRound: incident.confirmationRound,
        })),
      });
    }
    if (action === "RESOLVE" || action === "NOC_RESOLVE") {
      await tx.incidentCustomer.updateMany({
        where: { incidentId: incident.id },
        data: {
          status: IncidentCustomerStatus.PENDING,
          confirmationRound: incident.confirmationRound,
        },
      });
    }

    const record = await tx.incident.findFirst({
      where: { id, organizationId: session.organizationId },
      include: incidentInclude,
    });
    if (!record) return { kind: "NOT_FOUND" as const };
    const label = incidentLabel(record);
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: auditAction,
        entityType: "Incident",
        entityId: record.id,
        details: { label, searchText: `${label} ${record.description} ${JSON.stringify(changes)}`, changes },
      },
    });
    return { kind: "UPDATED" as const, incident: record };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  const result = await transaction.catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return { kind: "CONFLICT" as const };
    }
    throw error;
  });

  if (result.kind === "NOT_FOUND") return NextResponse.json({ error: "Incident not found." }, { status: 404 });
  if (result.kind === "CONFLICT") return NextResponse.json({ error: "This incident changed in another session. Reload it before continuing." }, { status: 409 });
  if (result.kind === "FORBIDDEN") return NextResponse.json({ error: "Your role or assignment does not allow this incident action." }, { status: 403 });
  if (result.kind === "INVALID_TRANSITION") return NextResponse.json({ error: "This action is not available at the incident's current workflow stage." }, { status: 409 });
  if (result.kind === "NOC_NOT_FOUND") return NextResponse.json({ error: "Select a Customer Support-configured NOC user in this organization." }, { status: 404 });
  if (result.kind === "ENGINEER_NOT_COVERED") return NextResponse.json({ error: "Select an Engineer whose region or PoP coverage matches this incident." }, { status: 409 });
  if (result.kind === "CUSTOMERS_NOT_FOUND") return NextResponse.json({ error: "One or more customers are not active in this organization." }, { status: 404 });
  if (result.kind === "DUPLICATE_CUSTOMER") return NextResponse.json({ error: "One or more selected customers are already linked to this incident." }, { status: 409 });
  if (result.kind === "CUSTOMER_NOT_LINKED") return NextResponse.json({ error: "That customer is not linked to this incident." }, { status: 404 });
  return NextResponse.json(redactCustomerContacts(result.incident, canReportIncidents(session.role)));
}
