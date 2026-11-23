import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { planSchema, requireBilling } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

/** GET /api/billing/plans — plans with their subscriber counts. POST — add a plan (administrators). */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const plans = await prisma.billingPlan.findMany({ where: { organizationId: session.organizationId }, orderBy: [{ active: "desc" }, { priceKobo: "asc" }], include: { _count: { select: { subscriptions: { where: { status: { not: "TERMINATED" } } } } } } });
  return NextResponse.json(plans.map(({ _count, ...p }) => ({ ...p, subscribers: _count.subscriptions })));
}

export async function POST(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = planSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid plan." }, { status: 400 });
  if (await prisma.billingPlan.findFirst({ where: { organizationId: session.organizationId, name: parsed.data.name } })) return NextResponse.json({ error: "A plan with that name already exists." }, { status: 409 });
  const plan = await prisma.$transaction(async (tx) => {
    const created = await tx.billingPlan.create({ data: { ...parsed.data, organizationId: session.organizationId } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.BILLING_PLAN_SAVED, entityType: "BillingPlan", entityId: created.id, details: { label: `Plan ${created.name} added`, ...parsed.data } } });
    return created;
  });
  return NextResponse.json(plan, { status: 201 });
}
