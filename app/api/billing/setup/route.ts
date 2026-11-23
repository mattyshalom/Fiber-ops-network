import { NextResponse } from "next/server";
import { requireBilling } from "@/lib/billing/api";

/** GET /api/billing/setup — what the router scripts need: the organization's paused-page path. */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  return NextResponse.json({ organizationId: session.organizationId, pausedPath: `/paused/${session.organizationId}` });
}
