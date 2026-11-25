import { randomUUID } from "crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { hasModule } from "@/lib/modules";
import { TEST_EVENT, type WebhookEvent, type WebhookPayload } from "@/lib/webhooks/events";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Queue an event for every active subscription in the organization that
 * listens for it. Pass the caller's transaction client so the event is only
 * queued if the change that caused it commits. Returns the number queued.
 * No-op while P5_WEBHOOKS_ENABLED is off.
 */
export async function enqueueWebhookEvent(db: Db, organizationId: string, event: WebhookEvent, data: Record<string, unknown>): Promise<number> {
  if (!(await hasModule(organizationId, "integrations"))) return 0;
  const subscriptions = await db.webhookSubscription.findMany({
    where: { organizationId, active: true, events: { has: event } },
    select: { id: true },
  });
  if (!subscriptions.length) return 0;
  const payload = buildPayload(organizationId, event, data);
  const { count } = await db.webhookDelivery.createMany({
    data: subscriptions.map((s) => ({ organizationId, subscriptionId: s.id, eventId: payload.id, event, payload: payload as unknown as Prisma.InputJsonObject })),
  });
  return count;
}

/** Queue a test event for one subscription (whatever events it listens for). */
export async function enqueueTestEvent(db: Db, organizationId: string, subscriptionId: string, actor: string) {
  const payload = buildPayload(organizationId, TEST_EVENT, { message: "Test delivery from ThinkNet FiberOps.", requestedBy: actor });
  return db.webhookDelivery.create({
    data: { organizationId, subscriptionId, eventId: payload.id, event: TEST_EVENT, payload: payload as unknown as Prisma.InputJsonObject },
    select: { id: true },
  });
}

function buildPayload(organizationId: string, event: WebhookPayload["event"], data: Record<string, unknown>): WebhookPayload {
  return { id: randomUUID(), event, organizationId, createdAt: new Date().toISOString(), data };
}
