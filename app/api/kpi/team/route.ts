import { NextResponse } from "next/server";
import { isAppraiser, requireKpi } from "@/lib/kpi/access";
import { KpiError, teamFor } from "@/lib/kpi/service";

/** GET /api/kpi/team?period=YYYY-MM — the people I appraise, with their month's score and appraisal status. */
export async function GET(request: Request) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  if (!isAppraiser(viewer.role)) return NextResponse.json({ error: "Only appraisers can see the team." }, { status: 403 });
  try {
    return NextResponse.json(await teamFor(viewer, new URL(request.url).searchParams.get("period")));
  } catch (error) {
    if (error instanceof KpiError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
