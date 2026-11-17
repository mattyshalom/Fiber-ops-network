import { NextResponse } from "next/server";
import { canViewScorecard, requireKpi } from "@/lib/kpi/access";
import { summarizeYear } from "@/lib/kpi/history";
import { loadTarget } from "@/lib/kpi/service";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ userId: string }> };

/** GET /api/kpi/people/:userId|me/history?year=YYYY — signed months with quarter and year averages. */
export async function GET(request: Request, { params }: Context) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  const target = await loadTarget(viewer, (await params).userId);
  if (!target || !canViewScorecard(viewer, target)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const raw = new URL(request.url).searchParams.get("year");
  const year = raw ? Number(raw) : new Date().getFullYear();
  if (!Number.isInteger(year) || year < 2020 || year > 2100) return NextResponse.json({ error: "Year must be like 2026." }, { status: 400 });
  const signed = await prisma.kpiAppraisal.findMany({
    where: { organizationId: viewer.organizationId, userId: target.id, status: "SIGNED", period: { startsWith: `${year}-` } },
    select: { period: true, rating: true, overallScore: true, staffAcknowledgedAt: true },
  });
  return NextResponse.json(summarizeYear(year, signed.map((s) => ({ period: s.period, rating: s.rating, overallScore: s.overallScore, acknowledged: !!s.staffAcknowledgedAt }))));
}
