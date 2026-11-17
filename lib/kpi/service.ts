import type { KpiAppraisal } from "@prisma/client";
import { buildScorecards, kpiTimeZone, type Scorecard } from "@/lib/kpi/collect";
import { canAppraise, canViewScorecard, type KpiViewer } from "@/lib/kpi/access";
import { currentPeriod, PERIOD_RE } from "@/lib/kpi/periods";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

export class KpiError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** A valid month that is not in the future; defaults to the current month. */
export async function resolvePeriod(organizationId: string, raw: string | null | undefined) {
  const timeZone = await kpiTimeZone(organizationId);
  const now = currentPeriod(timeZone);
  if (!raw) return { period: now, current: now, timeZone };
  if (!PERIOD_RE.test(raw)) throw new KpiError("Month must be YYYY-MM.");
  if (raw > now) throw new KpiError("That month has not started yet.");
  return { period: raw, current: now, timeZone };
}

export function presentAppraisal(a: KpiAppraisal | null, opts: { forAppraiser: boolean }) {
  if (!a) return null;
  // Drafts are the appraiser's working notes until signed.
  if (a.status !== "SIGNED" && !opts.forAppraiser) return null;
  return {
    id: a.id, period: a.period, status: a.status, rating: a.rating, comment: a.comment, overallScore: a.overallScore,
    appraiserId: a.appraiserId, signedAt: a.signedAt, staffAcknowledgedAt: a.staffAcknowledgedAt, staffComment: a.staffComment, updatedAt: a.updatedAt,
  };
}

export async function loadTarget(viewer: KpiViewer, userId: string) {
  const id = userId === "me" ? viewer.id : userId;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return prisma.user.findFirst({ where: { id, organizationId: viewer.organizationId }, select: { id: true, displayName: true, role: true, isActive: true, supervisorId: true } });
}

/** One person's scorecard: the frozen copy when the month is signed, otherwise computed now. */
export async function scorecardFor(viewer: KpiViewer, userId: string, rawPeriod: string | null) {
  const target = await loadTarget(viewer, userId);
  if (!target || !canViewScorecard(viewer, target)) throw new KpiError("Not found.", 404);
  const { period, current, timeZone } = await resolvePeriod(viewer.organizationId, rawPeriod);
  const forAppraiser = canAppraise(viewer, target);
  const appraisal = await prisma.kpiAppraisal.findUnique({ where: { organizationId_userId_period: { organizationId: viewer.organizationId, userId: target.id, period } } });
  const built = await buildScorecards(viewer.organizationId, period);
  const live = built.cards.find((c) => c.user.id === target.id) ?? null;
  const frozen = appraisal?.status === "SIGNED" && appraisal.snapshot ? (appraisal.snapshot as unknown as Pick<Scorecard, "metrics" | "overall">) : null;
  return {
    user: target, period, currentPeriod: current, timeZone, live: built.live, notes: built.notes,
    frozen: !!frozen,
    metrics: frozen?.metrics ?? live?.metrics ?? [],
    overall: frozen?.overall ?? live?.overall ?? { score: null, coverage: 0, suggestedRating: null },
    appraisal: presentAppraisal(appraisal, { forAppraiser }),
    canAppraise: forAppraiser,
    canSign: forAppraiser && !built.live,
    canReopen: forAppraiser && appraisal?.status === "SIGNED" && (viewer.role === "ORG_ADMIN" || viewer.role === "PLATFORM_ADMIN"),
    canAcknowledge: viewer.id === target.id && appraisal?.status === "SIGNED" && !appraisal.staffAcknowledgedAt,
  };
}

/** The appraiser's team list for a month. */
export async function teamFor(viewer: KpiViewer, rawPeriod: string | null) {
  const { period, current, timeZone } = await resolvePeriod(viewer.organizationId, rawPeriod);
  const built = await buildScorecards(viewer.organizationId, period);
  const cards = built.cards.filter((c) => canAppraise(viewer, c.user));
  const appraisals = await prisma.kpiAppraisal.findMany({ where: { organizationId: viewer.organizationId, period, userId: { in: cards.map((c) => c.user.id) } } });
  return {
    period, currentPeriod: current, timeZone, live: built.live, notes: built.notes,
    // Administrators assign field engineers to a supervisor from the team list.
    supervisors: isAdminRole(viewer.role) ? await prisma.user.findMany({ where: { organizationId: viewer.organizationId, role: "FIELD_SUPERVISOR", isActive: true }, select: { id: true, displayName: true }, orderBy: { displayName: "asc" } }) : [],
    people: cards.map((c) => {
      const a = appraisals.find((x) => x.userId === c.user.id);
      const scored = c.metrics.filter((m) => m.kind !== "count" && m.enabled && m.weight > 0);
      const overall = a?.status === "SIGNED" && a.snapshot ? (a.snapshot as unknown as Scorecard).overall : c.overall;
      return {
        user: c.user, overall,
        scored: scored.filter((m) => m.score !== null).length, scorable: scored.length,
        belowTarget: scored.filter((m) => m.score !== null && m.score < 100).map((m) => m.label),
        appraisal: a ? { status: a.status, rating: a.rating, acknowledged: !!a.staffAcknowledgedAt } : null,
      };
    }).sort((x, y) => x.user.role.localeCompare(y.user.role) || x.user.displayName.localeCompare(y.user.displayName)),
  };
}
