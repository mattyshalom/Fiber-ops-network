import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { requireBilling, UUID } from "@/lib/billing/api";
import { enqueue, runForSubscription } from "@/lib/billing/enforce";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/billing/subscriptions/:id/disconnect — drop the subscriber's PPPoE
 * session now (their router re-dials at once): for a stuck session or to
 * apply a change straight away. NOC staff may do this too.
 */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  if (!["PLATFORM_ADMIN", "ORG_ADMIN", "CUSTOMER_SUPPORT", "NOC_ENGINEER"].includes(session.role)) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  const sub = await prisma.subscription.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, accessType: true, customer: { select: { accountRef: true, name: true } } } });
  if (!sub) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  if (sub.accessType !== "PPPOE") return NextResponse.json({ error: "Static links have no session to disconnect." }, { status: 400 });
  await prisma.$transaction(async (tx) => {
    await enqueue(tx, session.organizationId, id, ["DISCONNECT"], "Disconnected by staff");
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.SUBSCRIPTION_CHANGED, entityType: "Subscription", entityId: id, details: { label: `${sub.customer.accountRef} · ${sub.customer.name}: disconnected by staff` } } });
  });
  const router = await runForSubscription(id);
  return NextResponse.json({ router });
}
