import type { Prisma } from "@prisma/client";
import { allGatesResolved, requiredSignoffsComplete } from "@/lib/closeout";
import { enqueueWebhookEvent } from "@/lib/webhooks/emit";
import { closeoutBecameReady } from "@/lib/webhooks/events";

type CloseoutState = { gates: unknown; signoffs: unknown };

/** Ready = every gate passed/waived/N.A. and every required role has signed off. */
export function closeoutIsReady(state: CloseoutState): boolean {
  return allGatesResolved(state.gates) && requiredSignoffsComplete(state.signoffs);
}

/**
 * Called inside the gate / waiver / sign-off transaction: queues
 * project.closeoutReady only when this update is the one that made it ready.
 */
export async function emitCloseoutReadyIfNew(
  tx: Prisma.TransactionClient,
  organizationId: string,
  closeout: { id: string; projectId: string },
  before: CloseoutState,
  after: CloseoutState,
) {
  if (!closeoutBecameReady(closeoutIsReady(before), closeoutIsReady(after))) return 0;
  const project = await tx.project.findFirst({ where: { id: closeout.projectId, organizationId }, select: { code: true, name: true } });
  return enqueueWebhookEvent(tx, organizationId, "project.closeoutReady", {
    projectId: closeout.projectId, closeoutId: closeout.id, code: project?.code ?? null, name: project?.name ?? null,
  });
}
