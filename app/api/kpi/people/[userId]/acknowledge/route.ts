import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { requireKpi } from "@/lib/kpi/access";
import { PERIOD_RE } from "@/lib/kpi/periods";
import { presentAppraisal } from "@/lib/kpi/service";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ userId: string }> };
const schema = z.object({ period: z.string().regex(PERIOD_RE), comment: z.string().trim().max(5000).nullable().optional() }).strict();

/** POST /api/kpi/people/me/acknowledge { period, comment? } — I have read my signed appraisal (and may respond). */
export async function POST(request: Request, { params }: Context) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  const userId = (await params).userId;
  if (userId !== "me" && userId !== viewer.id) return NextResponse.json({ error: "You can only acknowledge your own appraisal." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { period, comment? }." }, { status: 400 });
  const key = { organizationId_userId_period: { organizationId: viewer.organizationId, userId: viewer.id, period: parsed.data.period } };
  const appraisal = await prisma.kpiAppraisal.findUnique({ where: key });
  if (!appraisal || appraisal.status !== "SIGNED") return NextResponse.json({ error: "There is no signed appraisal for that month." }, { status: 404 });
  if (appraisal.staffAcknowledgedAt) return NextResponse.json({ error: "Already acknowledged." }, { status: 409 });
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.kpiAppraisal.update({ where: key, data: { staffAcknowledgedAt: new Date(), staffComment: parsed.data.comment || null } });
    await tx.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: AUDIT.KPI_APPRAISAL_ACKNOWLEDGED, entityType: "KpiAppraisal", entityId: row.id, details: { label: `${viewer.name} · ${row.period}`, responded: !!parsed.data.comment } } });
    return row;
  });
  return NextResponse.json(presentAppraisal(updated, { forAppraiser: false }));
}
