import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { planSchema, requireBilling, UUID } from "@/lib/billing/api";
import { enqueue } from "@/lib/billing/enforce";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/**
 * PATCH /api/billing/plans/:id — change a plan (administrators). A speed change
 * reaches online subscribers at once (CoA, queued per subscriber), the others at their next login;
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
    let speedChanges = 0;
    if (updated.downloadKbps !== existing.downloadKbps || updated.uploadKbps !== existing.uploadKbps) {
      // Online subscribers get the new speed in place; the others at their next login.
      const online = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT DISTINCT s.id FROM "Subscription" s JOIN radius.radacct a ON a.username = s.username AND a.acctstoptime IS NULL
         WHERE s."planId" = ${id}::uuid AND s."accessType" = 'PPPOE' AND s.status IN ('ACTIVE', 'GRACE')`;
      for (const s of online) await enqueue(tx, session.organizationId, s.id, ["COA"], `Plan ${updated.name} speed changed`);
      speedChanges = online.length;
    }
    return { ...updated, speedChanges };
  });
  return NextResponse.json(plan);
}
