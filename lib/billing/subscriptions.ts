import type { Prisma, SubscriptionStatus } from "@prisma/client";
import { AUDIT } from "@/lib/audit-events";
import { generatePassword, ntHash } from "@/lib/billing/nt-hash";
import { prisma } from "@/lib/prisma";

/**
 * Subscriber changes (docs/p9-billing.md §2). Every change writes a
 * SubscriptionEvent and an audit entry in the same transaction. In B1 a status
 * or plan change reaches the router at the customer's next login; B2 adds the
 * automatic disconnect that makes it immediate.
 */

type Actor = { organizationId: string; id: string | null };

export async function recordEvent(tx: Prisma.TransactionClient, actor: Actor, subscriptionId: string, kind: string, data: { fromStatus?: SubscriptionStatus | null; toStatus?: SubscriptionStatus | null; reason?: string | null } = {}) {
  await tx.subscriptionEvent.create({ data: { organizationId: actor.organizationId, subscriptionId, kind, actorId: actor.id, fromStatus: data.fromStatus ?? null, toStatus: data.toStatus ?? null, reason: data.reason ?? null } });
}

/** A new PPPoE password: returns it once (to show the customer) and stores only the hash. */
export function newPassword(given?: string) {
  const password = given ?? generatePassword();
  return { password, hash: ntHash(password) };
}

export async function resetPassword(actor: Actor & { id: string }, subscriptionId: string, label: string) {
  const { password, hash } = newPassword();
  await prisma.$transaction(async (tx) => {
    await tx.subscription.update({ where: { id: subscriptionId }, data: { ntHash: hash } });
    await recordEvent(tx, actor, subscriptionId, "PASSWORD_RESET");
    await tx.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: AUDIT.SUBSCRIPTION_PASSWORD_RESET, entityType: "Subscription", entityId: subscriptionId, details: { label: `${label}: PPPoE password reset` } } });
  });
  return password;
}

/** Status words for people (also used in the UI). */
export const STATUS_TEXT: Record<SubscriptionStatus, string> = {
  PENDING: "Not active yet", ACTIVE: "Active", GRACE: "Grace period", SUSPENDED: "Suspended", TERMINATED: "Terminated",
};
