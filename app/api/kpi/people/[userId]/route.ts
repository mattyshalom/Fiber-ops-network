import { NextResponse } from "next/server";
import { requireKpi } from "@/lib/kpi/access";
import { KpiError, scorecardFor } from "@/lib/kpi/service";

type Context = { params: Promise<{ userId: string }> };

/** GET /api/kpi/people/:userId|me?period=YYYY-MM — a scorecard with the records behind each metric. */
export async function GET(request: Request, { params }: Context) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  try {
    return NextResponse.json(await scorecardFor(viewer, (await params).userId, new URL(request.url).searchParams.get("period")));
  } catch (error) {
    if (error instanceof KpiError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
