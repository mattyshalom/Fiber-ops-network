import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { canAppraise, requireKpi } from "@/lib/kpi/access";
import { buildScorecards } from "@/lib/kpi/collect";
import { KpiError, loadTarget, presentAppraisal, resolvePeriod } from "@/lib/kpi/service";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

type Context = { params: Promise<{ userId: string }> };
const schema = z.object({
  period: z.string(),
  action: z.enum(["save", "sign", "reopen"]),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  comment: z.string().trim().max(5000).nullable().optional(),
}).strict();

/**
 * PUT /api/kpi/people/:userId/appraisal
 *   save   — keep a draft (only appraisers see it)
 *   sign   — after the month has ended, with a rating and a comment; the scorecard is frozen
 *   reopen — administrators only: back to draft (the person must acknowledge again)
 */
export async function PUT(request: Request, { params }: Context) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  const target = await loadTarget(viewer, (await params).userId);
  if (!target || !canAppraise(viewer, target)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { period, action, rating?, comment? }." }, { status: 400 });
  const input = parsed.data;
  let period: string;
  try { ({ period } = await resolvePeriod(viewer.organizationId, input.period)); } catch (error) {
    if (error instanceof KpiError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  const key = { organizationId_userId_period: { organizationId: viewer.organizationId, userId: target.id, period } };
  const existing = await prisma.kpiAppraisal.findUnique({ where: key });

  if (input.action === "reopen") {
    if (!isAdminRole(viewer.role)) return NextResponse.json({ error: "Only an administrator can reopen a signed appraisal." }, { status: 403 });
    if (existing?.status !== "SIGNED") return NextResponse.json({ error: "This appraisal is not signed." }, { status: 409 });
    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.kpiAppraisal.update({ where: key, data: { status: "DRAFT", signedAt: null, snapshot: Prisma.DbNull, staffAcknowledgedAt: null } });
      await tx.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: AUDIT.KPI_APPRAISAL_REOPENED, entityType: "KpiAppraisal", entityId: row.id, details: { label: `${target.displayName} · ${period}`, previousRating: existing.rating } } });
      return row;
    });
    return NextResponse.json(presentAppraisal(updated, { forAppraiser: true }));
  }

  if (existing?.status === "SIGNED") return NextResponse.json({ error: "This appraisal is signed. An administrator can reopen it." }, { status: 409 });
  const rating = input.rating ?? existing?.rating ?? null;
  const comment = input.comment !== undefined ? input.comment || null : existing?.comment ?? null;
  const built = await buildScorecards(viewer.organizationId, period);
  const card = built.cards.find((c) => c.user.id === target.id);

  if (input.action === "sign") {
    if (built.live) return NextResponse.json({ error: "A month can be signed once it has ended." }, { status: 409 });
    if (!rating) return NextResponse.json({ error: "Choose a rating from 1 to 5." }, { status: 400 });
    if (!comment || comment.length < 10) return NextResponse.json({ error: "Write a comment of at least 10 characters: what went well and what to improve." }, { status: 400 });
  }
  const signing = input.action === "sign";
  const data = {
    role: target.role, rating, comment, appraiserId: viewer.id,
    overallScore: card?.overall.score ?? null,
    status: signing ? "SIGNED" : "DRAFT",
    ...(signing ? { signedAt: new Date(), snapshot: (card ? { metrics: card.metrics, overall: card.overall } : { metrics: [], overall: { score: null, coverage: 0, suggestedRating: null } }) as unknown as Prisma.InputJsonValue } : {}),
  };
  const saved = await prisma.$transaction(async (tx) => {
    const row = await tx.kpiAppraisal.upsert({ where: key, create: { organizationId: viewer.organizationId, userId: target.id, period, ...data }, update: data });
    await tx.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: signing ? AUDIT.KPI_APPRAISAL_SIGNED : AUDIT.KPI_APPRAISAL_SAVED, entityType: "KpiAppraisal", entityId: row.id, details: { label: `${target.displayName} · ${period}`, rating, overallScore: data.overallScore } } });
    return row;
  });
  return NextResponse.json(presentAppraisal(saved, { forAppraiser: true }));
}
