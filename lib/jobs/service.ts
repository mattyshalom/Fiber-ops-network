import { Prisma, type FieldJobKind, type FieldJobStatus } from "@prisma/client";
import { z } from "zod";
import { queueJobNotices } from "@/lib/jobs/notices";
import { prisma } from "@/lib/prisma";

/**
 * Technician jobs (docs/p13-operations-platform-plan.md T10): one list of visits across incidents,
 * connection-request surveys and installations, ONU replacements and maintenance.
 *   dispatch   administrators, NOC engineers, field supervisors and customer support create and assign;
 *   work       the technician it is assigned to moves it on (on the way → on site → done) and
 *              records the outcome, photos, the customer's signature and the materials used.
 * Survey and installation jobs follow the connection request's surveyor / installer (synced here),
 * so the requests screen stays where those are decided.
 */

export class JobError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
export type Actor = { id: string; organizationId: string; role: string; name?: string };

const DISPATCH_ROLES = new Set(["PLATFORM_ADMIN", "ORG_ADMIN", "NOC_ENGINEER", "FIELD_SUPERVISOR", "CUSTOMER_SUPPORT"]);
export const canDispatch = (role: string) => DISPATCH_ROLES.has(role);
const TECH_ROLES = new Set(["ENGINEER", "FIELD_SUPERVISOR", "NOC_ENGINEER", "ORG_ADMIN", "PLATFORM_ADMIN"]);
export const canBeAssigned = (role: string) => TECH_ROLES.has(role);

export const KIND_LABEL: Record<FieldJobKind, string> = { INCIDENT: "Fault", SURVEY: "Survey", INSTALL: "Installation", ONU_REPLACEMENT: "ONU replacement", MAINTENANCE: "Maintenance" };
export const OPEN_STATUSES: FieldJobStatus[] = ["OPEN", "ASSIGNED", "EN_ROUTE", "ON_SITE"];
/** The order a technician moves a job along. */
const NEXT: Partial<Record<FieldJobStatus, FieldJobStatus[]>> = { ASSIGNED: ["EN_ROUTE", "ON_SITE"], EN_ROUTE: ["ON_SITE", "ASSIGNED"], ON_SITE: ["EN_ROUTE"] };

export const jobSelect = {
  id: true, kind: true, status: true, title: true, details: true, scheduledAt: true, address: true, latitude: true, longitude: true,
  startedAt: true, arrivedAt: true, doneAt: true, outcome: true, signedByName: true, signedAt: true, oldSerial: true, newSerial: true, createdAt: true, updatedAt: true,
  incidentId: true, serviceRequestId: true, customerId: true, ontId: true,
  assignedTo: { select: { id: true, displayName: true } }, createdBy: { select: { displayName: true } },
  customer: { select: { id: true, accountRef: true, name: true, phone: true, address: true } },
  incident: { select: { id: true, title: true, status: true, severity: true } },
  serviceRequest: { select: { id: true, stage: true, name: true, phone: true, plan: { select: { name: true } } } },
  ont: { select: { id: true, serial: true, ontId: true, ponIfIndex: true, status: true, rxDbm: true, device: { select: { id: true, name: true } } } },
  _count: { select: { photos: true, materials: true } },
} satisfies Prisma.FieldJobSelect;

const kinds = ["INCIDENT", "SURVEY", "INSTALL", "ONU_REPLACEMENT", "MAINTENANCE"] as const;
export const createJobSchema = z.object({
  kind: z.enum(["INCIDENT", "ONU_REPLACEMENT", "MAINTENANCE"]),
  title: z.string().trim().min(3).max(160).optional(),
  details: z.string().trim().max(4000).optional().nullable(),
  assignedToId: z.string().uuid().nullable().optional(),
  scheduledAt: z.string().datetime().nullable().optional(),
  incidentId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  ontId: z.string().uuid().optional(),
  address: z.string().trim().max(300).optional().nullable(),
}).strict();
export const KINDS = kinds;

/** [longitude, latitude] of a GeoJSON point (or a line's first point), for the map link. */
export function pointOf(geometry: unknown): [number, number] | null {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  const c = g?.type === "Point" ? g.coordinates : g?.type === "LineString" ? (g.coordinates as unknown[])?.[0] : null;
  return Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number" ? [c[0], c[1]] : null;
}

async function checkAssignee(organizationId: string, userId: string | null | undefined) {
  if (!userId) return;
  const u = await prisma.user.findFirst({ where: { id: userId, organizationId, isActive: true }, select: { role: true } });
  if (!u || !canBeAssigned(u.role)) throw new JobError("Choose an engineer, field supervisor or NOC engineer of this organization.");
}

/** A new job: a fault (from an incident), an ONU replacement (customer + ONT), or maintenance. */
export async function createJob(actor: Actor, input: z.infer<typeof createJobSchema>) {
  if (!canDispatch(actor.role)) throw new JobError("Only dispatchers (NOC, supervisors, support, administrators) create jobs.", 403);
  await checkAssignee(actor.organizationId, input.assignedToId);
  const data: Prisma.FieldJobUncheckedCreateInput = { organizationId: actor.organizationId, kind: input.kind, title: input.title ?? "", details: input.details ?? null, createdById: actor.id,
    assignedToId: input.assignedToId ?? null, status: input.assignedToId ? "ASSIGNED" : "OPEN", scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null, address: input.address ?? null };
  if (input.kind === "INCIDENT") {
    if (!input.incidentId) throw new JobError("Choose the incident.");
    const inc = await prisma.incident.findFirst({ where: { id: input.incidentId, organizationId: actor.organizationId }, select: { id: true, title: true, asset: { select: { name: true, geometry: true } }, customers: { take: 1, select: { customer: { select: { id: true, address: true, latitude: true, longitude: true } } } } } });
    if (!inc) throw new JobError("Incident not found.", 404);
    const c = inc.customers[0]?.customer;
    const point = pointOf(inc.asset?.geometry);
    Object.assign(data, { incidentId: inc.id, title: input.title ?? `Fault: ${inc.title}`.slice(0, 160), customerId: input.customerId ?? c?.id ?? null,
      address: input.address ?? c?.address ?? inc.asset?.name ?? null, latitude: point?.[1] ?? c?.latitude ?? null, longitude: point?.[0] ?? c?.longitude ?? null });
  }
  if (input.kind === "ONU_REPLACEMENT") {
    if (!input.customerId) throw new JobError("Choose the customer whose ONU is replaced.");
    const c = await prisma.customer.findFirst({ where: { id: input.customerId, organizationId: actor.organizationId }, select: { id: true, accountRef: true, name: true, address: true, latitude: true, longitude: true } });
    if (!c) throw new JobError("Customer not found.", 404);
    const ont = input.ontId ? await prisma.nmsOnt.findFirst({ where: { id: input.ontId, organizationId: actor.organizationId }, select: { id: true, serial: true } })
      : await prisma.nmsOnt.findFirst({ where: { organizationId: actor.organizationId, customerId: c.id, status: { not: "REMOVED" } }, select: { id: true, serial: true } });
    if (input.ontId && !ont) throw new JobError("ONU not found.", 404);
    Object.assign(data, { customerId: c.id, ontId: ont?.id ?? null, oldSerial: ont?.serial ?? null, title: input.title ?? `Replace ONU: ${c.accountRef} ${c.name}`.slice(0, 160),
      address: input.address ?? c.address, latitude: c.latitude, longitude: c.longitude });
  }
  if (input.kind === "MAINTENANCE") {
    if (!input.title) throw new JobError("Say what the job is.");
    if (input.customerId && !await prisma.customer.findFirst({ where: { id: input.customerId, organizationId: actor.organizationId } })) throw new JobError("Customer not found.", 404);
    data.customerId = input.customerId ?? null;
  }
  return prisma.$transaction(async (tx) => {
    const job = await tx.fieldJob.create({ data });
    // The technician hears of it on Telegram / e-mail (lib/jobs/notices.ts).
    await queueJobNotices(tx, actor.organizationId, job.id, null, job, actor.id);
    await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "FIELD_JOB_CREATED", entityType: "FieldJob", entityId: job.id.toString(), details: { label: `Job #${job.id}: ${job.title}` } } });
    return job;
  });
}

async function load(actor: Actor, id: bigint) {
  const job = await prisma.fieldJob.findFirst({ where: { id, organizationId: actor.organizationId } });
  if (!job) throw new JobError("Job not found.", 404);
  return job;
}
const isMine = (actor: Actor, job: { assignedToId: string | null }) => job.assignedToId === actor.id;

/** Reassign, reschedule, edit or cancel (dispatchers). */
export async function updateJob(actor: Actor, id: bigint, input: { assignedToId?: string | null; scheduledAt?: string | null; details?: string | null; cancel?: boolean; reason?: string | null }) {
  if (!canDispatch(actor.role)) throw new JobError("Only dispatchers change jobs.", 403);
  const job = await load(actor, id);
  if (job.status === "DONE" || job.status === "CANCELLED") throw new JobError("This job is closed.", 409);
  if (job.serviceRequestId && (input.assignedToId !== undefined || input.cancel)) throw new JobError("Survey and installation jobs follow the connection request: assign or close them there.", 409);
  await checkAssignee(actor.organizationId, input.assignedToId);
  const data: Prisma.FieldJobUpdateInput = {};
  if (input.assignedToId !== undefined) { data.assignedTo = input.assignedToId ? { connect: { id: input.assignedToId } } : { disconnect: true }; data.status = input.assignedToId ? "ASSIGNED" : "OPEN"; }
  if (input.scheduledAt !== undefined) data.scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
  if (input.details !== undefined) data.details = input.details;
  if (input.cancel) { data.status = "CANCELLED"; data.outcome = input.reason ? `Cancelled: ${input.reason}` : "Cancelled"; }
  await prisma.$transaction(async (tx) => {
    const after = await tx.fieldJob.update({ where: { id }, data });
    await queueJobNotices(tx, actor.organizationId, id, job, after, actor.id);
    await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: input.cancel ? "FIELD_JOB_CANCELLED" : "FIELD_JOB_UPDATED", entityType: "FieldJob", entityId: id.toString(), details: { label: `Job #${id}: ${input.cancel ? "cancelled" : "changed"}${input.reason ? ` (${input.reason})` : ""}` } } });
  });
}

/** The technician moves the job along: on the way, on site (or back). `at`: when it happened (sent later from a phone that was offline). */
export async function moveJob(actor: Actor, id: bigint, to: FieldJobStatus, at?: Date) {
  const job = await load(actor, id);
  if (!isMine(actor, job) && !canDispatch(actor.role)) throw new JobError("This job is not assigned to you.", 403);
  if (!NEXT[job.status]?.includes(to)) throw new JobError(`A job that is ${job.status.toLowerCase().replace("_", " ")} cannot go to ${to.toLowerCase().replace("_", " ")}.`, 409);
  const now = at ?? new Date();
  await prisma.fieldJob.update({ where: { id }, data: { status: to, ...(to === "EN_ROUTE" && !job.startedAt ? { startedAt: now } : {}), ...(to === "ON_SITE" ? { arrivedAt: job.arrivedAt ?? now, startedAt: job.startedAt ?? now } : {}) } });
  // The incident's timeline shows the visit.
  if (job.incidentId && (to === "EN_ROUTE" || to === "ON_SITE")) await incidentNote(actor, job.incidentId, `Technician ${to === "EN_ROUTE" ? "on the way" : "on site"} (job #${id})${at && sentLater(at) ? `, at ${at.toISOString()}; sent later from a phone that was offline` : ""}.`);
}

/** Sent more than 2 minutes after it happened. */
export const sentLater = (at: Date, now = new Date()) => now.getTime() - at.getTime() > 120_000;

async function incidentNote(actor: Actor, incidentId: string, text: string, db: Prisma.TransactionClient = prisma) {
  await db.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "INCIDENT_FIELD_UPDATE", entityType: "Incident", entityId: incidentId, details: { label: text } } });
}

/** Survey and installation jobs follow their connection request (called after every request action). `actorId`: who acted (not told of their own change). */
export async function syncRequestJobs(organizationId: string, requestId: bigint, db: Prisma.TransactionClient | typeof prisma = prisma, actorId: string | null = null) {
  const r = await db.serviceRequest.findFirst({ where: { id: requestId, organizationId }, select: { id: true, name: true, phone: true, address: true, latitude: true, longitude: true, stage: true, customerId: true,
    surveyorId: true, surveyAt: true, surveyResult: true, installerId: true, installAt: true, installedAt: true, plan: { select: { name: true } } } });
  if (!r) return;
  const now = new Date();
  for (const kind of ["SURVEY", "INSTALL"] as const) {
    const assignee = kind === "SURVEY" ? r.surveyorId : r.installerId;
    const existing = await db.fieldJob.findUnique({ where: { serviceRequestId_kind: { serviceRequestId: r.id, kind } } });
    if (!existing && !assignee) continue;
    const finished = kind === "SURVEY" ? !!r.surveyResult : r.stage === "DONE";
    const lost = r.stage === "LOST" && !finished;
    const status: FieldJobStatus = finished ? "DONE" : lost ? "CANCELLED" : !assignee ? "OPEN"
      : existing && existing.assignedToId === assignee && (existing.status === "EN_ROUTE" || existing.status === "ON_SITE") ? existing.status : "ASSIGNED";
    const data = {
      title: `${kind === "SURVEY" ? "Survey" : "Install"}: ${r.name}${r.plan ? ` (${r.plan.name})` : ""}`.slice(0, 160), assignedToId: assignee, scheduledAt: kind === "SURVEY" ? r.surveyAt : r.installAt,
      address: r.address, latitude: r.latitude, longitude: r.longitude, customerId: r.customerId, status,
      ...(status === "DONE" && !existing?.doneAt ? { doneAt: kind === "INSTALL" ? r.installedAt ?? now : now } : {}),
      ...(status === "CANCELLED" && existing?.status !== "CANCELLED" ? { outcome: existing?.outcome ?? "The connection request was closed." } : {}),
    };
    if (existing) {
      if (existing.status === "DONE" || existing.status === "CANCELLED") continue; // recorded visits stay as they were
      const after = await db.fieldJob.update({ where: { id: existing.id }, data });
      await queueJobNotices(db, organizationId, existing.id, existing, after, actorId);
    } else {
      const created = await db.fieldJob.create({ data: { organizationId, kind, serviceRequestId: r.id, ...data } });
      await queueJobNotices(db, organizationId, created.id, null, created, actorId);
    }
  }
}

