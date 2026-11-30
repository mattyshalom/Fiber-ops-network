import { NextResponse } from "next/server";
import { z } from "zod";
import { changePlan, currentPeriod, PlanChangeError, quote } from "@/lib/billing/plan-change";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { naira } from "@/lib/billing/ledger";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.object({ subscriptionId: z.string().uuid(), planId: z.string().uuid() });

/** What a change would do, in words (shown before the customer confirms). */
function describe(q: ReturnType<typeof quote>, plan: string) {
  if (q.kind === "UPGRADE_NOW") return `${plan} starts now. You pay ${naira(q.chargeKobo)} from your wallet for the ${q.daysLeft} days left this month; then the new price each month.`;
  if (q.kind === "AT_RENEWAL") return `${plan} starts at your next renewal on ${q.effective.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Africa/Lagos" })}. You keep your current speed until then.`;
  if (q.kind === "CANCEL_PENDING") return "Your planned change is cancelled; you stay on your current plan.";
  return `${plan} starts now; you pay the new price at your next renewal.`;
}

async function load(orgId: string, customerId: string, body: unknown) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new PlanChangeError("Choose a plan.", 400);
  const sub = await prisma.subscription.findFirst({ where: { id: parsed.data.subscriptionId, customerId, organizationId: orgId, status: { not: "TERMINATED" } }, include: { plan: true } });
  const plan = await prisma.billingPlan.findFirst({ where: { id: parsed.data.planId, organizationId: orgId, active: true } });
  if (!sub || !plan) throw new PlanChangeError("Choose one of the plans on offer.", 404);
  return { sub, plan };
}

/** PUT /api/my/:orgId/plan — quote a change. POST — make it. */
export async function PUT(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalRead);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  try {
    const { sub, plan } = await load(orgId, session.customerId, await request.json().catch(() => null));
    const q = quote(sub, plan, new Date(), rollupTimeZone(), await currentPeriod(prisma, orgId, sub, rollupTimeZone()));
    return NextResponse.json({ quote: q, text: describe(q, plan.name) });
  } catch (error) {
    if (error instanceof PlanChangeError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalAction);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (session.preview) return NextResponse.json({ error: "This is a staff preview: plan changes are turned off." }, { status: 403 });
  try {
    const { sub, plan } = await load(orgId, session.customerId, await request.json().catch(() => null));
    const done = await changePlan(orgId, sub.id, plan.id, { id: null, label: "by the customer" });
    return NextResponse.json({ ok: true, text: describe(done.quote, plan.name) });
  } catch (error) {
    if (error instanceof PlanChangeError) return NextResponse.json({ error: error.message, shortKobo: error.shortKobo ?? null }, { status: error.status });
    throw error;
  }
}
