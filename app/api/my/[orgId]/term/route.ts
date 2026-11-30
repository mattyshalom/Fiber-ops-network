import { NextResponse } from "next/server";
import { z } from "zod";
import { AccountChangeError, setTerm } from "@/lib/billing/account-changes";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };
const schema = z.object({ subscriptionId: z.string().uuid(), termMonths: z.number().int() }).strict();

/**
 * POST /api/my/:orgId/term { subscriptionId, termMonths } — the customer chooses to pay every 1, 3
 * or 12 months, from the next renewal (docs/p13 T9). Nothing is charged now.
 */
export async function POST(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalAction);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (session.preview) return NextResponse.json({ error: "This is a staff preview: changing settings is turned off." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose 1, 3 or 12 months." }, { status: 400 });
  try {
    return NextResponse.json(await setTerm(orgId, parsed.data.subscriptionId, parsed.data.termMonths, { id: null, label: "by the customer" }, session.customerId));
  } catch (error) {
    if (error instanceof AccountChangeError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
