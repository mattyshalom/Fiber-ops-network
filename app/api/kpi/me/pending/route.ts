import { NextResponse } from "next/server";
import { requireKpi } from "@/lib/kpi/access";
import { prisma } from "@/lib/prisma";

/** GET /api/kpi/me/pending — signed appraisals I have not acknowledged yet (for the navigation badge). */
export async function GET() {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  const pending = await prisma.kpiAppraisal.findMany({ where: { organizationId: viewer.organizationId, userId: viewer.id, status: "SIGNED", staffAcknowledgedAt: null }, select: { period: true }, orderBy: { period: "desc" } });
  return NextResponse.json({ pending: pending.map((p) => p.period) });
}
