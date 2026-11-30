import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { oltFleet } from "@/lib/nms/olt-dashboard";

/**
 * GET /api/nms/olts — the OLT dashboard (docs/p13-operations-platform-plan.md T4): every OLT with
 * its ONT counts, PON port use, parts and temperatures; PON ports needing attention; the weakest
 * light and the ONUs offline across all OLTs. Customer names only for NOC, support and
 * administrators (as on the ONT list). Reads the database only; nothing is sent to the OLTs.
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const showCustomers = !["ENGINEER", "NETWORK_PLANNER", "FIELD_SUPERVISOR"].includes(session.role);
  return NextResponse.json(await oltFleet(session.organizationId, showCustomers));
}
