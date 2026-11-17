import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";
import { eventsSchema, requireWebhookAdmin, subscriptionSelect } from "@/lib/webhooks/admin";
import { encryptSecret, generateWebhookSecret, secretHint } from "@/lib/webhooks/crypto";
import { resolveWebhookUrl } from "@/lib/webhooks/url-guard";

/**
 * GET  /api/p5/webhooks — the organization's subscriptions with delivery counts (last 7 days).
 * POST /api/p5/webhooks — { url, events, description? } → creates a subscription and
 *      returns its signing secret ONCE. It cannot be read again; rotate to replace it.
 */
const createSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  events: eventsSchema,
  description: z.string().trim().max(200).optional(),
}).strict();

export async function GET() {
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [subscriptions, counts] = await Promise.all([
    prisma.webhookSubscription.findMany({ where: withOrgScope(session), orderBy: { createdAt: "asc" }, select: subscriptionSelect }),
    prisma.webhookDelivery.groupBy({ by: ["subscriptionId", "status"], where: withOrgScope(session, { createdAt: { gte: since } }), _count: { _all: true } }),
  ]);
  return NextResponse.json(subscriptions.map((s) => ({
    ...s,
    last7Days: Object.fromEntries(counts.filter((c) => c.subscriptionId === s.id).map((c) => [c.status, c._count._all])),
  })));
}

export async function POST(request: Request) {
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid webhook." }, { status: 400 });
  const check = await resolveWebhookUrl(parsed.data.url);
  if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 400 });

  const secret = generateWebhookSecret();
  const created = await prisma.$transaction(async (tx) => {
    const subscription = await tx.webhookSubscription.create({
      data: {
        organizationId: session.organizationId,
        url: check.url.toString(),
        description: parsed.data.description || null,
        events: parsed.data.events,
        secretEncrypted: encryptSecret(secret),
        secretHint: secretHint(secret),
        createdById: session.id,
      },
      select: subscriptionSelect,
    });
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.WEBHOOK_CREATED, entityType: "WebhookSubscription", entityId: subscription.id,
        details: { label: `Webhook to ${check.url.host}`, url: subscription.url, events: subscription.events } as Prisma.InputJsonObject,
      },
    });
    return subscription;
  });
  return NextResponse.json({ ...created, secret }, { status: 201 });
}
