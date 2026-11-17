import { NextResponse } from "next/server";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";
import { requireWebhookAdmin, UUID } from "@/lib/webhooks/admin";
import { deliverOne } from "@/lib/webhooks/deliver";
import { enqueueTestEvent } from "@/lib/webhooks/emit";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

/** POST — queue a webhook.test event and attempt it immediately; a failure then retries like any delivery. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  if (!UUID.test(id)) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  const limited = rateLimited(RATE_LIMITS.webhookTest, session.organizationId, "Too many test sends.");
  if (limited) return limited;
  const subscription = await prisma.webhookSubscription.findFirst({ where: withOrgScope(session, { id }), select: { id: true, active: true } });
  if (!subscription) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  if (!subscription.active) return NextResponse.json({ error: "Enable the webhook before sending a test." }, { status: 409 });
  const delivery = await enqueueTestEvent(prisma, session.organizationId, id, session.email);
  await deliverOne(delivery.id);
  const result = await prisma.webhookDelivery.findUnique({
    where: { id: delivery.id },
    select: { id: true, status: true, attempts: true, responseStatus: true, lastError: true, nextAttemptAt: true },
  });
  return NextResponse.json(result);
}
