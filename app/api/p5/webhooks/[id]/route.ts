import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";
import { eventsSchema, requireWebhookAdmin, subscriptionSelect, UUID } from "@/lib/webhooks/admin";
import { resolveWebhookUrl } from "@/lib/webhooks/url-guard";

/** PATCH { url?, events?, description?, active? } · DELETE — one subscription in the admin's organization. */
type Context = { params: Promise<{ id: string }> };
const patchSchema = z.object({
  url: z.string().trim().min(1).max(2000).optional(),
  events: eventsSchema.optional(),
  description: z.string().trim().max(200).nullable().optional(),
  active: z.boolean().optional(),
}).strict();

export async function PATCH(request: Request, { params }: Context) {
  const { id } = await params;
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  if (!UUID.test(id)) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid change." }, { status: 400 });
  const existing = await prisma.webhookSubscription.findFirst({ where: withOrgScope(session, { id }), select: { id: true } });
  if (!existing) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });

  const data: Prisma.WebhookSubscriptionUpdateInput = {};
  if (parsed.data.url !== undefined) {
    const check = await resolveWebhookUrl(parsed.data.url);
    if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 400 });
    data.url = check.url.toString();
  }
  if (parsed.data.events) data.events = parsed.data.events;
  if (parsed.data.description !== undefined) data.description = parsed.data.description || null;
  if (parsed.data.active !== undefined) data.active = parsed.data.active;

  const updated = await prisma.$transaction(async (tx) => {
    const subscription = await tx.webhookSubscription.update({ where: { id }, data, select: subscriptionSelect });
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.WEBHOOK_UPDATED, entityType: "WebhookSubscription", entityId: id,
        details: { label: `Webhook to ${new URL(subscription.url).host} updated`, changes: parsed.data } as Prisma.InputJsonObject,
      },
    });
    return subscription;
  });
  return NextResponse.json(updated);
}

export async function DELETE(_request: Request, { params }: Context) {
  const { id } = await params;
  const { session, response } = await requireWebhookAdmin();
  if (!session) return response;
  if (!UUID.test(id)) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  const existing = await prisma.webhookSubscription.findFirst({ where: withOrgScope(session, { id }), select: { id: true, url: true } });
  if (!existing) return NextResponse.json({ error: "Webhook not found." }, { status: 404 });
  await prisma.$transaction([
    prisma.webhookSubscription.delete({ where: { id } }),
    prisma.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.WEBHOOK_DELETED, entityType: "WebhookSubscription", entityId: id,
        details: { label: `Webhook to ${new URL(existing.url).host} deleted`, url: existing.url },
      },
    }),
  ]);
  return NextResponse.json({ deleted: true });
}
