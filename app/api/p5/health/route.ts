import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { AUDIT } from "@/lib/audit-events";
import { flags } from "@/lib/feature-flags";
import { withOrgScope } from "@/lib/org-partitioning";
import { DEGRADATION_BANDS, type DegradationBand } from "@/lib/p5/degradation";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/p5/health?band=WARNING
 *
 * Closure degradation as stored by the nightly job (npm run p5:degradation),
 * for the signed-in user's organization. `band` optionally filters the list.
 * Closures the job has not processed yet are counted under `notComputed`.
 *
 * Feature gate: P5_DEGRADATION_JOB_ENABLED (404 when off).
 */
export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!flags.p5DegradationJob) return NextResponse.json({ error: "Closure health predictions are not enabled." }, { status: 404 });

  const bandParam = new URL(request.url).searchParams.get("band");
  const bandFilter = (DEGRADATION_BANDS as readonly string[]).includes(bandParam ?? "") ? (bandParam as DegradationBand) : null;

  const [closures, lastRun] = await Promise.all([
    prisma.asset.findMany({
      where: withOrgScope(session, { type: "CLOSURE", status: { not: "RETIRED" as const } }),
      select: { id: true, code: true, name: true, status: true, properties: true },
      orderBy: { code: "asc" },
    }),
    prisma.auditEvent.findFirst({
      where: withOrgScope(session, { action: AUDIT.P5_DEGRADATION_JOB_COMPLETED }),
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  const summary: Record<DegradationBand, number> = { OK: 0, WARNING: 0, CRITICAL: 0, FAIL: 0 };
  let notComputed = 0;
  const items = [];
  for (const closure of closures) {
    const profile = (closure.properties as { closure?: Record<string, unknown> } | null)?.closure ?? {};
    const pct = typeof profile.degradationPct === "number" ? profile.degradationPct : null;
    const band = (DEGRADATION_BANDS as readonly unknown[]).includes(profile.degradationBand) ? (profile.degradationBand as DegradationBand) : null;
    if (pct === null || band === null) { notComputed += 1; continue; }
    summary[band] += 1;
    if (bandFilter && band !== bandFilter) continue;
    items.push({
      id: closure.id,
      code: closure.code,
      name: closure.name,
      status: closure.status,
      degradationPct: pct,
      band,
      computedAt: typeof profile.degradationComputedAt === "string" ? profile.degradationComputedAt : null,
    });
  }
  items.sort((a, b) => b.degradationPct - a.degradationPct);

  return NextResponse.json({
    lastRunAt: lastRun?.createdAt ?? null,
    closureCount: closures.length,
    notComputed,
    summary,
    closures: items,
  });
}
