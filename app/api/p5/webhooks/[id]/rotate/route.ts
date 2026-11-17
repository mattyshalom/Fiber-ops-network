import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";
import { requireWebhookAdmin, subscriptionSelect, UUID } from "@/lib/webhooks/admin";
import { encryptSecret, generateWebhookSecret, secretHint } from "@/lib/webhooks/crypto";

/** POST — replace the signing secret; the new one is returned ONCE. The old one stops working immediately. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  if (!UUID.test(id)) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  const existing = await prisma.webhookSubscription.findFirst({ where: withOrgScope(session, { id }), select: { id: true, url: true } });
  if (!existing) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  const secret = generateWebhookSecret();
  const [subscription] = await prisma.$transaction([
    prisma.webhookSubscription.update({ where: { id }, data: { secretEncrypted: encryptSecret(secret), secretHint: secretHint(secret) }, select: subscriptionSelect }),
    prisma.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.WEBHOOK_SECRET_ROTATED, entityType: "WebhookSubscription", entityId: id,
        details: { label: `Webhook secret rotated for ${new URL(existing.url).host}` },
      },
    }),
  ]);
  return NextResponse.json({ ...subscription, secret });
}
