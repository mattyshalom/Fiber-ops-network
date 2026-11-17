import { NextResponse } from "next/server";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";
import { requireWebhookAdmin, UUID } from "@/lib/webhooks/admin";
import { deliverOne } from "@/lib/webhooks/deliver";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

/**
 * POST — send a delivery again now (same event id, so receivers can deduplicate).
 * Allowed for FAILED and DELIVERED deliveries; the attempt counter restarts.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ deliveryId: string }> }) {
  const { deliveryId } = await params;
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  if (!UUID.test(deliveryId)) return NextResponse.json({ error: "Delivery not found." }, { status: 404 });
  const limited = rateLimited(RATE_LIMITS.webhookRedeliver, session.organizationId, "Too many redeliveries.");
  if (limited) return limited;
  const reset = await prisma.webhookDelivery.updateMany({
    where: withOrgScope(session, { id: deliveryId, status: { in: ["FAILED", "DELIVERED"] } }),
    data: { status: "PENDING", attempts: 0, nextAttemptAt: new Date(), lastError: null },
  });
  if (!reset.count) return NextResponse.json({ error: "Only failed or delivered deliveries can be sent again." }, { status: 409 });
  await deliverOne(deliveryId);
  const result = await prisma.webhookDelivery.findUnique({
    where: { id: deliveryId },
    select: { id: true, status: true, attempts: true, responseStatus: true, lastError: true, nextAttemptAt: true },
  });
  return NextResponse.json(result);
}
