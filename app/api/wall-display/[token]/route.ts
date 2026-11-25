import { NextResponse } from "next/server";
import { clientIp } from "@/lib/billing/portal-api";
import { nocWall } from "@/lib/nms/wall";
import { findWallDisplay } from "@/lib/nms/wall-display";
import { checkRateLimit, RATE_LIMITS } from "@/lib/rate-limit";

/** GET /api/wall-display/:token — the NOC wall for a wall TV link (no session; docs/p11-modules.md §15). */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const limit = checkRateLimit(RATE_LIMITS.wallDisplayView, `${clientIp(request)}|${token.slice(0, 12)}`);
  if (!limit.allowed) return NextResponse.json({ error: "Too many requests." }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  const display = await findWallDisplay(token);
  if (!display) return NextResponse.json({ error: "This display link is not valid any more." }, { status: 404 });
  return NextResponse.json({ ...(await nocWall(display.organizationId)), organization: display.organization.name, display: display.name }, { headers: { "Cache-Control": "no-store" } });
}
