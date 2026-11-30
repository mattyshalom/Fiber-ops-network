import { NextResponse } from "next/server";
import { z } from "zod";
import { AccountChangeError, discountSchema, setDiscount, setTerm, termOptions } from "@/lib/billing/account-changes";
import { requireBilling, UUID } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";
import { canManageBilling } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };

/**
 * GET  /api/billing/subscriptions/:id/terms — what 1, 3 and 12 months cost; the discount.
 * POST { action: "term", termMonths }              Customer Support and administrators (from the next renewal)
 * POST { action: "discount", percent, until, reason } administrators (docs/p13 T9)
 */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Service not found." }, { status: 404 });
  const sub = await prisma.subscription.findFirst({ where: { id, organizationId: session.organizationId }, select: { termMonths: true, discountPercent: true, discountUntil: true, discountReason: true, paidUntil: true, plan: { select: { priceKobo: true, vatPercent: true, vatInclusive: true } } } });
  if (!sub) return NextResponse.json({ error: "Service not found." }, { status: 404 });
  return NextResponse.json({ termMonths: sub.termMonths, discount: { percent: sub.discountPercent, until: sub.discountUntil, reason: sub.discountReason }, options: await termOptions(session.organizationId, sub) });
}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("term"), termMonths: z.number().int() }),
  z.object({ action: z.literal("discount"), percent: z.number(), until: z.string().nullable().optional(), reason: z.string().nullable().optional() }),
]);

export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Service not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid change." }, { status: 400 });
  const actor = { id: session.id, label: session.name };
  try {
    if (parsed.data.action === "term") return NextResponse.json(await setTerm(session.organizationId, id, parsed.data.termMonths, actor));
    if (!canManageBilling(session.role)) return NextResponse.json({ error: "Only administrators give discounts." }, { status: 403 });
    const d = discountSchema.safeParse({ percent: parsed.data.percent, until: parsed.data.until ?? null, reason: parsed.data.reason ?? null });
    if (!d.success) return NextResponse.json({ error: d.error.issues[0]?.message ?? "Invalid discount." }, { status: 400 });
    await setDiscount(session.organizationId, id, d.data, actor);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof AccountChangeError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
