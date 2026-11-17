import { NextResponse } from "next/server";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";
import { requireWebhookAdmin, UUID } from "@/lib/webhooks/admin";

/** GET — the subscription's 50 most recent deliveries (payloads included for debugging). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  if (!UUID.test(id)) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  const subscription = await prisma.webhookSubscription.findFirst({ where: withOrgScope(session, { id }), select: { id: true } });
  if (!subscription) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  const deliveries = await prisma.webhookDelivery.findMany({
    where: withOrgScope(session, { subscriptionId: id }),
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true, eventId: true, event: true, status: true, attempts: true, responseStatus: true, lastError: true,
      nextAttemptAt: true, lastAttemptAt: true, deliveredAt: true, createdAt: true, payload: true,
    },
  });
  return NextResponse.json(deliveries);
}
