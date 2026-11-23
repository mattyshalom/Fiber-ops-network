import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { planSchema, requireBilling, UUID } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/**
 * PATCH /api/billing/plans/:id — change a plan (administrators). A speed change
 * reaches each subscriber at their next login (automatic reconnection: B2);
 * price changes apply from each subscriber's next renewal.
 */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Plan not found." }, { status: 404 });
  const parsed = planSchema.partial().safeParse(await request.json().catch(() => null));
  if (!parsed.success || !Object.keys(parsed.data).length) return NextResponse.json({ error: parsed.success ? "Nothing to change." : parsed.error.issues[0]?.message }, { status: 400 });
  const existing = await prisma.billingPlan.findFirst({ where: { id, organizationId: session.organizationId } });
  if (!existing) return NextResponse.json({ error: "Plan not found." }, { status: 404 });
  if (parsed.data.name && parsed.data.name !== existing.name && await prisma.billingPlan.findFirst({ where: { organizationId: session.organizationId, name: parsed.data.name } })) {
    return NextResponse.json({ error: "A plan with that name already exists." }, { status: 409 });
  }
  const plan = await prisma.$transaction(async (tx) => {
    const updated = await tx.billingPlan.update({ where: { id }, data: parsed.data });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.BILLING_PLAN_SAVED, entityType: "BillingPlan", entityId: id, details: { label: `Plan ${updated.name} changed`, changes: parsed.data } } });
    return updated;
  });
  return NextResponse.json(plan);
}
