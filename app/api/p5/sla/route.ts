import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { AUDIT } from "@/lib/audit-events";
import { flags } from "@/lib/feature-flags";
import { withOrgScope } from "@/lib/org-partitioning";
import { SLA_RISK_LEVELS, type SlaRisk } from "@/lib/p5/sla-risk";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/p5/sla
 *
 * Customer SLA risk as stored by the nightly forecast (npm run p5:sla-forecast),
 * for the signed-in user's organization. Returns counts per risk level and the
 * customers at MEDIUM risk or worse. `lastRun` is null until the job has run
 * at least once; before that every score is the column default.
 *
 * Feature gate: P5_SLA_FORECAST_ENABLED (404 when off).
 */
const AT_RISK: SlaRisk[] = ["CRITICAL", "HIGH", "MEDIUM"];

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!flags.p5SlaForecastJob) return NextResponse.json({ error: "SLA risk forecasts are not enabled." }, { status: 404 });

  const [grouped, atRisk, lastRun] = await Promise.all([
    prisma.customer.groupBy({
      by: ["slaRiskScore"],
      where: withOrgScope(session, { status: "ACTIVE" }),
      _count: { _all: true },
    }),
    prisma.customer.findMany({
      where: withOrgScope(session, { status: "ACTIVE", slaRiskScore: { in: AT_RISK } }),
      select: { id: true, accountRef: true, name: true, slaRiskScore: true, latitude: true, longitude: true },
      orderBy: { name: "asc" },
      take: 500,
    }),
    prisma.auditEvent.findFirst({
      where: withOrgScope(session, { action: AUDIT.P5_SLA_FORECAST_JOB_COMPLETED }),
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, details: true },
    }),
  ]);

  const summary = Object.fromEntries(SLA_RISK_LEVELS.map((level) => [level, 0])) as Record<SlaRisk, number>;
  for (const row of grouped) {
    const level = (SLA_RISK_LEVELS as readonly string[]).includes(row.slaRiskScore) ? (row.slaRiskScore as SlaRisk) : "UNKNOWN";
    summary[level] += row._count._all;
  }
  const rank = (risk: string) => AT_RISK.indexOf(risk as SlaRisk);
  atRisk.sort((a, b) => rank(a.slaRiskScore) - rank(b.slaRiskScore));

  const details = lastRun?.details as { horizonDays?: number } | null | undefined;
  return NextResponse.json({
    lastRun: lastRun ? { at: lastRun.createdAt, horizonDays: details?.horizonDays ?? null } : null,
    customerCount: Object.values(summary).reduce((total, n) => total + n, 0),
    summary,
    atRisk,
  });
}
