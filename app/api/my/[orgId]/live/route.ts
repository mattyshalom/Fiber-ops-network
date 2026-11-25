import { NextResponse } from "next/server";
import { liveFor } from "@/lib/billing/live";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string }> };

/** GET /api/my/:orgId/live — the customer's live connection(s); the page polls it every few seconds. */
export async function GET(request: Request, { params }: Context) {
  const { orgId } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalLive);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  return NextResponse.json(await liveFor(orgId, session.customerId), { headers: { "Cache-Control": "no-store" } });
}
