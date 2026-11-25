import { NextResponse } from "next/server";
import { z } from "zod";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { dedicatedAccount, PaystackActionError, paymentLink } from "@/lib/billing/paystack-actions";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("link"), amountKobo: z.number().int().min(10_000).max(100_000_000).optional() }),
  z.object({ action: z.literal("account") }),
]);

/** POST /api/my/:orgId/pay — the signed-in customer pays (Paystack checkout) or gets their own bank account number. */
export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalAction);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (session.preview) return NextResponse.json({ error: "This is a staff preview: paying and changing settings are turned off." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter an amount of at least ₦100." }, { status: 400 });
  try {
    if (parsed.data.action === "link") return NextResponse.json(await paymentLink(orgId, session.customerId, { amountKobo: parsed.data.amountKobo, callbackUrl: `${new URL(request.url).origin}/my/${orgId}?paid=1` }));
    return NextResponse.json(await dedicatedAccount(orgId, session.customerId));
  } catch (error) {
    if (error instanceof PaystackActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: "Online payment is not available right now. Please try again shortly." }, { status: 502 });
  }
}
