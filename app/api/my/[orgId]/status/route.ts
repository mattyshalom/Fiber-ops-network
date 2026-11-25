import { NextResponse } from "next/server";
import { connectionCheck } from "@/lib/billing/connection-check";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };

/** GET /api/my/:orgId/status — "is my internet down?" for the signed-in customer (docs/p9-billing.md §24). */
export async function GET(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalLive);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  return NextResponse.json(await connectionCheck(orgId, session.customerId), { headers: { "Cache-Control": "no-store" } });
}
