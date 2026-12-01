import { Prisma } from "@prisma/client";
import { z } from "zod";
import { JobError, type Actor, canDispatch, sentLater } from "@/lib/jobs/service";
import { normalizeSerial } from "@/lib/nms/olt-huawei";
import { prisma } from "@/lib/prisma";

/**
 * Finishing a job (docs/p13-operations-platform-plan.md T10): what was found and done, the
 * customer's sign-off, materials taken from the technician's van (inventory ISSUE movements linked
 * to the job), and for an ONU replacement: the new ONU leaves the van, the old one comes back to it
 * as faulty, and the customer's ONU serial on record changes so the OLT's new ONT is matched to the
 * customer as soon as it is registered. Nothing is sent to the OLT here (registering is T5).
 */

export const completeSchema = z.object({
  outcome: z.string().trim().min(3, "Say what was found and done.").max(4000),
  signedByName: z.string().trim().max(120).optional().nullable(),
  /** The drawn signature: a PNG data URL (at most ~200 KB). */
  signature: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "The signature must be a PNG drawing.").max(280_000).optional().nullable(),
  materials: z.array(z.object({ itemId: z.string().uuid(), quantity: z.number().positive().max(100_000), serialNumber: z.string().trim().max(120).optional().nullable() })).max(40).default([]),
  /** ONU replacement: the serial of the ONU put in, and (if different from the record) the one taken out. */
  newSerial: z.string().trim().max(40).optional().nullable(),
  oldSerial: z.string().trim().max(40).optional().nullable(),
}).strict();
export type CompleteInput = z.infer<typeof completeSchema>;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The technician's van or bag: a FIELD_STORE location held by them. */
export async function vanOf(organizationId: string, userId: string, db: Prisma.TransactionClient | typeof prisma = prisma) {
  return db.inventoryLocation.findFirst({ where: { organizationId, assignedUserId: userId, isActive: true }, orderBy: { createdAt: "asc" }, select: { id: true, code: true, name: true } });
}

/** What is in a van now (for the completion form). */
export async function vanStock(organizationId: string, locationId: string) {
  const [balances, serials] = await Promise.all([
    prisma.inventoryBalance.findMany({ where: { organizationId, locationId, quantity: { gt: 0 } }, include: { item: { select: { id: true, sku: true, name: true, unit: true, serialized: true } } }, orderBy: { item: { name: "asc" } } }),
    prisma.inventorySerialBalance.findMany({ where: { organizationId, locationId }, select: { itemId: true, serialNumber: true }, orderBy: { serialNumber: "asc" } }),
  ]);
  return balances.map((b) => ({ itemId: b.itemId, sku: b.item.sku, name: b.item.name, unit: b.item.unit, serialized: b.item.serialized, available: b.quantity.minus(b.reservedQuantity).toNumber(),
    serials: b.item.serialized ? serials.filter((s) => s.itemId === b.itemId).map((s) => s.serialNumber) : [] }));
}

async function takeFromVan(tx: Prisma.TransactionClient, actor: Actor, vanId: string, jobId: bigint, m: { itemId: string; quantity: number; serialNumber?: string | null }) {
  const item = await tx.inventoryItem.findFirst({ where: { id: m.itemId, organizationId: actor.organizationId }, select: { id: true, name: true, serialized: true, unit: true } });
  if (!item) throw new JobError("A material is not in the inventory list.", 404);
  const quantity = new Prisma.Decimal(m.quantity);
  const serial = m.serialNumber?.trim() || null;
  if (item.serialized && (!serial || !quantity.equals(1))) throw new JobError(`${item.name}: give its serial (one at a time).`);
  if (!item.serialized && serial) throw new JobError(`${item.name} is not tracked by serial.`);
  if (serial) {
    const s = await tx.inventorySerialBalance.updateMany({ where: { organizationId: actor.organizationId, itemId: item.id, serialNumber: serial, locationId: vanId }, data: { locationId: null } });
    if (!s.count) throw new JobError(`${item.name} ${serial} is not in your van.`, 409);
  }
  const bal = await tx.inventoryBalance.findUnique({ where: { itemId_locationId: { itemId: item.id, locationId: vanId } } });
  if (!bal || bal.quantity.minus(bal.reservedQuantity).lessThan(quantity)) throw new JobError(`Not enough ${item.name} in your van (${bal ? bal.quantity.minus(bal.reservedQuantity).toString() : "0"} ${item.unit}).`, 409);
  const upd = await tx.inventoryBalance.updateMany({ where: { itemId: item.id, locationId: vanId, version: bal.version }, data: { quantity: { decrement: quantity }, version: { increment: 1 } } });
  if (upd.count !== 1) throw new JobError("Stock changed meanwhile; try again.", 409);
  await tx.inventoryMovement.create({ data: { organizationId: actor.organizationId, itemId: item.id, type: "ISSUE", quantity, fromLocationId: vanId, serialNumber: serial, fieldJobId: jobId, actorId: actor.id, notes: `Used on job #${jobId}` } });
  return item;
}

/** The ONU taken out comes back into the van as faulty, when it is in the inventory as issued. */
async function returnOld(tx: Prisma.TransactionClient, actor: Actor, vanId: string, jobId: bigint, serial: string) {
  const s = await tx.inventorySerialBalance.findFirst({ where: { organizationId: actor.organizationId, serialNumber: { equals: serial, mode: "insensitive" }, locationId: null }, select: { id: true, itemId: true, serialNumber: true } });
  if (!s) return false; // installed before stock was kept, or not an inventory item
  await tx.inventorySerialBalance.update({ where: { id: s.id }, data: { locationId: vanId } });
  await tx.inventoryBalance.upsert({ where: { itemId_locationId: { itemId: s.itemId, locationId: vanId } }, create: { organizationId: actor.organizationId, itemId: s.itemId, locationId: vanId, quantity: 1 }, update: { quantity: { increment: 1 }, version: { increment: 1 } } });
  await tx.inventoryMovement.create({ data: { organizationId: actor.organizationId, itemId: s.itemId, type: "RETURN", quantity: 1, toLocationId: vanId, serialNumber: s.serialNumber, fieldJobId: jobId, actorId: actor.id, notes: `Faulty: taken out on job #${jobId}` } });
  return true;
}

/** `at`: when the technician finished (sent later from a phone that was offline); default now. */
export async function completeJob(actor: Actor, id: bigint, input: CompleteInput, at?: Date) {
  const job = await prisma.fieldJob.findFirst({ where: { id, organizationId: actor.organizationId } });
  if (!job) throw new JobError("Job not found.", 404);
  if (job.assignedToId !== actor.id && !canDispatch(actor.role)) throw new JobError("This job is not assigned to you.", 403);
  if (job.status === "DONE" || job.status === "CANCELLED") throw new JobError("This job is already closed.", 409);
  let signature: Buffer | null = null;
  if (input.signature) {
    signature = Buffer.from(input.signature.split(",")[1], "base64");
    if (!signature.subarray(0, 8).equals(PNG)) throw new JobError("The signature must be a PNG drawing.");
  }
  if (signature && !input.signedByName) throw new JobError("Write the name of the person who signed.");
  const replacement = job.kind === "ONU_REPLACEMENT";
  const newSerial = input.newSerial ? normalizeSerial(input.newSerial) : null;
  if (replacement && !newSerial) throw new JobError("Give the serial of the new ONU.");
  const oldSerial = input.oldSerial ? normalizeSerial(input.oldSerial) : job.oldSerial;
  const technician = job.assignedToId ?? actor.id;
  const van = input.materials.length || replacement ? await vanOf(actor.organizationId, technician) : null;
  if (input.materials.length && !van) throw new JobError("No van or bag is set up for this technician in Inventory, so materials cannot be taken from it.", 409);
  const now = at ?? new Date();
  const late = at && sentLater(at) ? `; finished at ${at.toISOString()}, sent later from a phone that was offline` : "";

  const result = await prisma.$transaction(async (tx) => {
    const used: string[] = [];
    for (const m of input.materials) used.push((await takeFromVan(tx, actor, van!.id, id, m)).name);
    let returned = false;
    if (replacement && van) {
      // The new ONU leaves the van when it is stock there; one bought elsewhere is just recorded.
      const inVan = await tx.inventorySerialBalance.findFirst({ where: { organizationId: actor.organizationId, locationId: van.id, serialNumber: { equals: newSerial!, mode: "insensitive" } }, select: { itemId: true, serialNumber: true } });
      if (inVan && !input.materials.some((m) => m.serialNumber && normalizeSerial(m.serialNumber) === newSerial)) used.push((await takeFromVan(tx, actor, van.id, id, { itemId: inVan.itemId, quantity: 1, serialNumber: inVan.serialNumber })).name);
      if (oldSerial) returned = await returnOld(tx, actor, van.id, id, oldSerial);
    }
    await tx.fieldJob.update({ where: { id }, data: {
      status: "DONE", doneAt: now, arrivedAt: job.arrivedAt ?? now, startedAt: job.startedAt ?? now, outcome: input.outcome,
      ...(signature ? { signature: new Uint8Array(signature), signedByName: input.signedByName, signedAt: now } : {}),
      ...(replacement ? { newSerial, oldSerial } : {}),
    } });
    if (replacement && job.customerId) {
      // The customer's ONU on record: the OLT's new ONT is matched to them by serial (lib/nms/onts.ts matchOnts).
      const req = await tx.serviceRequest.findFirst({ where: { organizationId: actor.organizationId, customerId: job.customerId }, orderBy: { createdAt: "desc" }, select: { id: true } });
      if (req) await tx.serviceRequest.update({ where: { id: req.id }, data: { ontSerial: newSerial } });
      await tx.ontDiscovery.updateMany({ where: { organizationId: actor.organizationId, serial: { equals: newSerial!, mode: "insensitive" }, reviewedAt: null }, data: { intendedCustomerId: job.customerId } });
      // The old ONT row keeps the customer until the OLT shows the change (T2 records SERIAL_CHANGED and keeps the link).
    }
    const label = `Job #${id} done${used.length ? `; used ${used.join(", ")}` : ""}${replacement ? `; ONU ${oldSerial ?? "?"} → ${newSerial}${returned ? " (old one back in the van as faulty)" : ""}` : ""}${late}`;
    await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "FIELD_JOB_DONE", entityType: "FieldJob", entityId: id.toString(), details: { label } } });
    if (job.incidentId) await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "INCIDENT_FIELD_UPDATE", entityType: "Incident", entityId: job.incidentId, details: { label: `Technician finished job #${id}: ${input.outcome.slice(0, 300)}` } } });
    return { used, returned };
  });
  return { ...result, ...(replacement ? { next: "Register the new ONU on the OLT (ONU discovery → Register…); it is matched to the customer by its serial." } : {}) };
}
