import { Prisma, type DeviceOperationStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isAdminRole, canOperateNms } from "@/lib/roles";

/**
 * Device operations (docs/p13-operations-platform-plan.md T1): the only path by which FiberOps
 * may change anything on a router, switch or OLT.
 *
 *   request  → the adapter has built the exact commands (preview); the device must allow
 *              changes from FiberOps (NmsDevice.writeEnabled, off by default) and the person
 *              must use two-step sign-in. Non-destructive operations are approved at once;
 *              destructive ones wait for a second person.
 *   approve  → an administrator or NOC engineer who did not request it, with two-step sign-in;
 *              within 24 hours (IFB's choice, 2026-11-30).
 *   claim    → the worker takes one approved operation, at most one running per device (a
 *              database rule), re-checking that the device still allows changes.
 *   finish   → output kept; DONE only when reading the device back confirms the change.
 *              Nothing is ever retried automatically: a failure waits for a person.
 *
 * ONU provisioning (T5, lib/provisioning/) builds the operations; sending them is switched off
 * until the commands have been tested on a spare PON port (lib/provisioning/runner.ts).
 */

export class DeviceOperationError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export type Actor = { id: string; organizationId: string; role: string };

/** An approval is valid this long; after that the operation must be requested again. */
export const APPROVAL_HOURS = 24;
/** A running operation with no result after this long is marked failed (never retried). */
export const RUNNING_TIMEOUT_MINUTES = 15;

export const OPEN_STATUSES: DeviceOperationStatus[] = ["AWAITING_APPROVAL", "APPROVED", "RUNNING"];

async function twoFactorOn(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { totpEnabledAt: true } });
  return !!u?.totpEnabledAt;
}

function audit(tx: Prisma.TransactionClient, organizationId: string, actorId: string | null, action: string, op: { id: string; summary: string; kind: string; deviceId: string }, extra: Record<string, unknown> = {}) {
  return tx.auditEvent.create({ data: { organizationId, actorId, action, entityType: "DeviceOperation", entityId: op.id, details: { label: op.summary, kind: op.kind, deviceId: op.deviceId, searchText: `${op.summary} ${op.kind}`, ...extra } as Prisma.InputJsonValue } });
}

/** Turn changes from FiberOps on or off for one device (administrators with two-step sign-in). */
export async function setDeviceWrites(actor: Actor, deviceId: string, enabled: boolean) {
  if (!isAdminRole(actor.role)) throw new DeviceOperationError("Only an administrator can allow changes on a device.", 403);
  if (enabled && !(await twoFactorOn(actor.id))) throw new DeviceOperationError("Turn on two-step sign-in for your account first.", 403);
  const device = await prisma.nmsDevice.findFirst({ where: { id: deviceId, organizationId: actor.organizationId }, select: { id: true, name: true, writeEnabled: true } });
  if (!device) throw new DeviceOperationError("Device not found.", 404);
  if (device.writeEnabled === enabled) return;
  await prisma.$transaction(async (tx) => {
    await tx.nmsDevice.update({ where: { id: device.id }, data: { writeEnabled: enabled, writeEnabledAt: enabled ? new Date() : null, writeEnabledById: enabled ? actor.id : null } });
    // Turning it off stops everything not yet running.
    if (!enabled) await tx.deviceOperation.updateMany({ where: { deviceId: device.id, status: { in: ["AWAITING_APPROVAL", "APPROVED"] } }, data: { status: "CANCELLED", decisionNote: "Changes from FiberOps were turned off for this device." } });
    await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: enabled ? "DEVICE_WRITES_ENABLED" : "DEVICE_WRITES_DISABLED", entityType: "NmsDevice", entityId: device.id, details: { label: device.name, searchText: `${device.name} changes from FiberOps ${enabled ? "allowed" : "stopped"}` } } });
  });
}

export type OperationRequest = {
  deviceId: string;
  kind: string;
  target: Record<string, unknown>;
  summary: string;
  /** The exact commands, one per line, as the adapter will send them. */
  commands: string[];
  destructive: boolean;
};

export async function requestOperation(actor: Actor, input: OperationRequest) {
  if (!canOperateNms(actor.role)) throw new DeviceOperationError("Your role cannot request changes on network equipment.", 403);
  if (!(await twoFactorOn(actor.id))) throw new DeviceOperationError("Changes on network equipment need two-step sign-in on your account (shield button in the top bar).", 403);
  if (!input.commands.length || input.commands.some((c) => !c.trim() || /[\r\n]/.test(c))) throw new DeviceOperationError("The operation has no valid commands.");
  const device = await prisma.nmsDevice.findFirst({ where: { id: input.deviceId, organizationId: actor.organizationId }, select: { id: true, name: true, writeEnabled: true } });
  if (!device) throw new DeviceOperationError("Device not found.", 404);
  if (!device.writeEnabled) throw new DeviceOperationError(`Changes from FiberOps are not allowed on ${device.name}. An administrator can allow them on the device's page.`, 409);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const op = await tx.deviceOperation.create({
      data: {
        organizationId: actor.organizationId, deviceId: device.id, kind: input.kind, target: input.target as Prisma.InputJsonValue,
        summary: input.summary.slice(0, 300), preview: input.commands.join("\n"), destructive: input.destructive, requestedById: actor.id,
        status: input.destructive ? "AWAITING_APPROVAL" : "APPROVED",
        ...(input.destructive ? {} : { approvedAt: now, decisionNote: "Not destructive: approved when requested." }),
      },
    });
    await audit(tx, actor.organizationId, actor.id, "DEVICE_OPERATION_REQUESTED", op, { destructive: op.destructive, preview: op.preview });
    return op;
  });
}

/** Who may approve (and reject) another person's request: administrators and NOC engineers. */
export const canApproveDeviceChanges = (role: string) => isAdminRole(role) || role === "NOC_ENGINEER";

export async function approveOperation(actor: Actor, id: string, now = new Date()) {
  if (!canApproveDeviceChanges(actor.role)) throw new DeviceOperationError("Only an administrator or NOC engineer can approve changes on network equipment.", 403);
  if (!(await twoFactorOn(actor.id))) throw new DeviceOperationError("Approving needs two-step sign-in on your account.", 403);
  const op = await prisma.deviceOperation.findFirst({ where: { id, organizationId: actor.organizationId }, include: { device: { select: { writeEnabled: true, name: true } } } });
  if (!op) throw new DeviceOperationError("Operation not found.", 404);
  if (op.status !== "AWAITING_APPROVAL") throw new DeviceOperationError("This operation is not waiting for approval.", 409);
  if (op.requestedById === actor.id) throw new DeviceOperationError("Someone other than the person who asked for it must approve it.", 403);
  if (now.getTime() - op.createdAt.getTime() > APPROVAL_HOURS * 3_600_000) {
    await prisma.deviceOperation.updateMany({ where: { id: op.id, status: "AWAITING_APPROVAL" }, data: { status: "EXPIRED", decisionNote: `Not approved within ${APPROVAL_HOURS} hours.` } });
    throw new DeviceOperationError(`Approval is only possible within ${APPROVAL_HOURS} hours. Request it again.`, 409);
  }
  if (!op.device.writeEnabled) throw new DeviceOperationError(`Changes from FiberOps are no longer allowed on ${op.device.name}.`, 409);
  await prisma.$transaction(async (tx) => {
    const r = await tx.deviceOperation.updateMany({ where: { id: op.id, status: "AWAITING_APPROVAL" }, data: { status: "APPROVED", approvedById: actor.id, approvedAt: now } });
    if (!r.count) throw new DeviceOperationError("This operation was changed meanwhile.", 409);
    await audit(tx, actor.organizationId, actor.id, "DEVICE_OPERATION_APPROVED", op);
  });
}

/** Reject (an approver) or cancel (the requester or an administrator) before it runs. */
export async function stopOperation(actor: Actor, id: string, how: "reject" | "cancel", note?: string | null) {
  const op = await prisma.deviceOperation.findFirst({ where: { id, organizationId: actor.organizationId } });
  if (!op) throw new DeviceOperationError("Operation not found.", 404);
  if (how === "reject" && !canApproveDeviceChanges(actor.role)) throw new DeviceOperationError("Only an administrator or NOC engineer can reject an operation.", 403);
  if (how === "reject" && op.requestedById === actor.id) throw new DeviceOperationError("Cancel your own request instead of rejecting it.", 403);
  if (how === "cancel" && op.requestedById !== actor.id && !isAdminRole(actor.role)) throw new DeviceOperationError("Only the person who asked for it, or an administrator, can cancel it.", 403);
  const allowed: DeviceOperationStatus[] = how === "reject" ? ["AWAITING_APPROVAL"] : ["AWAITING_APPROVAL", "APPROVED"];
  await prisma.$transaction(async (tx) => {
    const r = await tx.deviceOperation.updateMany({ where: { id: op.id, status: { in: allowed } }, data: { status: how === "reject" ? "REJECTED" : "CANCELLED", decisionNote: note?.slice(0, 300) || null, ...(how === "reject" ? { approvedById: actor.id, approvedAt: new Date() } : {}) } });
    if (!r.count) throw new DeviceOperationError(how === "reject" ? "Only an operation waiting for approval can be rejected." : "It is already running or finished.", 409);
    await audit(tx, actor.organizationId, actor.id, how === "reject" ? "DEVICE_OPERATION_REJECTED" : "DEVICE_OPERATION_CANCELLED", op, { note: note ?? null });
  });
}

/**
 * For the worker: expire old approvals, fail runs that stopped answering, then take the oldest
 * approved operation whose device has nothing running and still allows changes. Returns it
 * RUNNING, or null. Safe with several workers (row lock + one-running-per-device index).
 */
export async function claimNextOperation(now = new Date()) {
  await prisma.deviceOperation.updateMany({ where: { status: { in: ["AWAITING_APPROVAL", "APPROVED"] }, createdAt: { lt: new Date(now.getTime() - APPROVAL_HOURS * 3_600_000) } }, data: { status: "EXPIRED", decisionNote: `Not run within ${APPROVAL_HOURS} hours of the request.` } });
  await prisma.deviceOperation.updateMany({ where: { status: "RUNNING", startedAt: { lt: new Date(now.getTime() - RUNNING_TIMEOUT_MINUTES * 60_000) } }, data: { status: "FAILED", finishedAt: now, verified: false, verifyNote: "No result within the time limit. Check the device before asking again: the change may or may not have been made." } });
  try {
    return await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT o.id FROM "DeviceOperation" o JOIN "NmsDevice" d ON d.id = o."deviceId"
        WHERE o.status = 'APPROVED' AND d."writeEnabled"
          AND NOT EXISTS (SELECT 1 FROM "DeviceOperation" r WHERE r."deviceId" = o."deviceId" AND r.status = 'RUNNING')
        ORDER BY o."createdAt" LIMIT 1 FOR UPDATE OF o SKIP LOCKED`;
      if (!rows.length) return null;
      return tx.deviceOperation.update({ where: { id: rows[0].id }, data: { status: "RUNNING", startedAt: now } });
    });
  } catch (error) {
    // Another worker started one on the same device at the same moment: try again next cycle.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}

/** For the worker: record what happened. DONE needs the read-back to confirm the change. */
export async function finishOperation(id: string, result: { output: string; ran: boolean; verified: boolean; verifyNote?: string | null }, now = new Date()) {
  const op = await prisma.deviceOperation.findUnique({ where: { id } });
  if (!op || op.status !== "RUNNING") throw new DeviceOperationError("Only a running operation can be finished.", 409);
  const status: DeviceOperationStatus = result.ran && result.verified ? "DONE" : "FAILED";
  await prisma.$transaction(async (tx) => {
    await tx.deviceOperation.update({ where: { id }, data: { status, finishedAt: now, output: result.output.slice(0, 20_000), verified: result.verified, verifyNote: result.verifyNote?.slice(0, 500) ?? (result.ran && !result.verified ? "The commands ran but reading the device back did not confirm the change." : null) } });
    await audit(tx, op.organizationId, null, status === "DONE" ? "DEVICE_OPERATION_DONE" : "DEVICE_OPERATION_FAILED", op, { verified: result.verified });
  });
  return status;
}
