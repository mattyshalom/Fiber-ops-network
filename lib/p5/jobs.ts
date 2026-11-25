import { randomUUID } from "crypto";
import { ConnectionStatus, Prisma, SplitterStatus } from "@prisma/client";
import { AUDIT } from "@/lib/audit-events";
import { createServiceTracer, indexCustomerDropEnds, type ServiceTrace, type TraceEndpoint } from "@/lib/fiber-graph";
import { calculateOpticalBudget, parseOpticalBudgetConfig } from "@/lib/optical-budget";
import { closureInstalledAt, computeDegradation, type DegradationBand } from "@/lib/p5/degradation";
import { forecastSlaRisk, worstForecast, type SlaForecast, type SlaHorizonDays } from "@/lib/p5/sla-risk";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { mergeTopLevelProperties } from "@/lib/properties-merge";
import { buildBudgetPath, routeCableIds } from "@/lib/service-trace";
import { enqueueWebhookEvent } from "@/lib/webhooks/emit";
import { degradationCrossed, riskElevated } from "@/lib/webhooks/events";

/**
 * Nightly P5 jobs, run per organization by scripts/p5-*-job.ts (cron) rather
 * than a queue. Both are idempotent: re-running with unchanged data writes
 * nothing except the per-run audit summary.
 */

// ---------------------------------------------------------------------------
// All-organization runners (used by the one-shot scripts and the nightly worker)
// ---------------------------------------------------------------------------

export async function runDegradationForAllOrganizations(log: (line: string) => void = console.info) {
  const organizations = await prisma.organization.findMany({ where: moduleWhere("insights", "network"), select: { id: true, name: true } });
  const summaries: DegradationJobSummary[] = [];
  for (const organization of organizations) {
    const s = await runDegradationJob(organization.id);
    summaries.push(s);
    log(
      `${organization.name}: ${s.closures} closure(s), ${s.updated} updated, ${s.unchanged} unchanged, ${s.skippedConflicts} skipped (edited during run). ` +
      `Bands OK=${s.bands.OK} WARNING=${s.bands.WARNING} CRITICAL=${s.bands.CRITICAL} FAIL=${s.bands.FAIL}.`,
    );
  }
  return summaries;
}

export async function runSlaForecastForAllOrganizations(horizonDays: SlaHorizonDays, log: (line: string) => void = console.info) {
  const organizations = await prisma.organization.findMany({ where: moduleWhere("insights", "network"), select: { id: true, name: true } });
  const summaries: SlaForecastJobSummary[] = [];
  for (const organization of organizations) {
    const s = await runSlaForecastJob(organization.id, horizonDays);
    summaries.push(s);
    log(
      `${organization.name}: ${s.customers} active customer(s), ${s.updated} updated, ${s.unchanged} unchanged (${horizonDays}-day horizon). ` +
      `LOW=${s.risks.LOW} MEDIUM=${s.risks.MEDIUM} HIGH=${s.risks.HIGH} CRITICAL=${s.risks.CRITICAL} UNKNOWN=${s.risks.UNKNOWN}.`,
    );
  }
  return summaries;
}

/**
 * Oldest "last completed" time across organizations for a job's audit action,
 * or null if any organization has never had the job complete.
 */
export async function oldestLastRun(action: string): Promise<Date | null> {
  const [organizations, latest] = await Promise.all([
    prisma.organization.findMany({ select: { id: true } }),
    prisma.auditEvent.groupBy({ by: ["organizationId"], where: { action }, _max: { createdAt: true } }),
  ]);
  const byOrg = new Map(latest.map((row) => [row.organizationId, row._max.createdAt]));
  let oldest: Date | null = null;
  for (const { id } of organizations) {
    const at = byOrg.get(id);
    if (!at) return null;
    if (!oldest || at < oldest) oldest = at;
  }
  return oldest;
}

// ---------------------------------------------------------------------------
// Degradation
// ---------------------------------------------------------------------------

export type DegradationJobSummary = {
  runId: string;
  organizationId: string;
  closures: number;
  updated: number;
  unchanged: number;
  /** Closures edited by someone between our read and write; picked up next run. */
  skippedConflicts: number;
  bands: Record<DegradationBand, number>;
};

export async function runDegradationJob(organizationId: string, now = new Date()): Promise<DegradationJobSummary> {
  const runId = randomUUID();
  const closures = await prisma.asset.findMany({
    where: { organizationId, type: "CLOSURE", status: { not: "RETIRED" } },
    select: { id: true, code: true, name: true, properties: true, version: true, createdAt: true },
  });
  const spliceCounts = await prisma.fiberConnection.groupBy({
    by: ["assetId"],
    where: { organizationId, assetId: { in: closures.map((c) => c.id) }, status: { not: ConnectionStatus.RETIRED } },
    _count: { _all: true },
  });
  const spliceCountById = new Map(spliceCounts.map((row) => [row.assetId, row._count._all]));

  const summary: DegradationJobSummary = {
    runId, organizationId, closures: closures.length, updated: 0, unchanged: 0, skippedConflicts: 0,
    bands: { OK: 0, WARNING: 0, CRITICAL: 0, FAIL: 0 },
  };

  for (const closure of closures) {
    const props = (closure.properties && typeof closure.properties === "object" && !Array.isArray(closure.properties))
      ? closure.properties as Record<string, unknown>
      : {};
    const profile = (props.closure && typeof props.closure === "object") ? props.closure as Record<string, unknown> : {};
    const result = computeDegradation({
      installedAt: closureInstalledAt(profile, closure.createdAt),
      spliceCount: spliceCountById.get(closure.id) ?? 0,
      envZone: props.envZone,
      now,
    });
    summary.bands[result.band] += 1;

    if (profile.degradationPct === result.degradationPct && profile.degradationBand === result.band) {
      summary.unchanged += 1;
      continue;
    }
    const merged = mergeTopLevelProperties(props, {
      closure: { degradationPct: result.degradationPct, degradationBand: result.band, degradationComputedAt: now.toISOString() },
    });
    // Optimistic concurrency: only write if nobody changed the asset since we read it.
    // The webhook is queued in the same transaction, so it only goes out if the write lands.
    const count = await prisma.$transaction(async (tx) => {
      const { count: written } = await tx.asset.updateMany({
        where: { id: closure.id, organizationId, version: closure.version },
        data: { properties: merged as Prisma.InputJsonObject, version: { increment: 1 } },
      });
      if (written && degradationCrossed(profile.degradationBand, result.band)) {
        await enqueueWebhookEvent(tx, organizationId, "degradation.thresholdCrossed", {
          closureId: closure.id, code: closure.code, name: closure.name,
          degradationPct: result.degradationPct, band: result.band, previousBand: typeof profile.degradationBand === "string" ? profile.degradationBand : null,
        });
      }
      return written;
    });
    if (count) summary.updated += 1;
    else summary.skippedConflicts += 1;
  }

  await prisma.auditEvent.create({
    data: {
      organizationId,
      action: AUDIT.P5_DEGRADATION_JOB_COMPLETED,
      entityType: "Organization",
      entityId: organizationId,
      details: summary as unknown as Prisma.InputJsonObject,
    },
  });
  return summary;
}

// ---------------------------------------------------------------------------
// SLA forecast
// ---------------------------------------------------------------------------

export type SlaForecastJobSummary = {
  runId: string;
  organizationId: string;
  horizonDays: SlaHorizonDays;
  customers: number;
  updated: number;
  unchanged: number;
  risks: Record<SlaForecast["risk"], number>;
};

export async function runSlaForecastJob(organizationId: string, horizonDays: SlaHorizonDays): Promise<SlaForecastJobSummary> {
  const runId = randomUUID();
  const [customers, endpoints, connections, splitters, organization] = await Promise.all([
    prisma.customer.findMany({
      where: { organizationId, status: "ACTIVE" },
      select: { id: true, accountRef: true, name: true, slaRiskScore: true, ports: { select: { dropStrandId: true } } },
    }),
    prisma.fiberEndpoint.findMany({
      where: { organizationId },
      include: {
        strand: { include: { cable: { select: { id: true, code: true } } } },
        asset: { select: { id: true, code: true, name: true, type: true } },
      },
    }),
    prisma.fiberConnection.findMany({
      where: { organizationId, status: ConnectionStatus.COMMISSIONED },
      include: { asset: { select: { code: true, name: true } } },
    }),
    prisma.opticalSplitter.findMany({
      where: { organizationId, status: SplitterStatus.COMMISSIONED },
      select: { name: true, ratio: true, status: true, inputEndpointId: true, outputs: { select: { number: true, endpointId: true } } },
    }),
    prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } }),
  ]);

  const config = parseOpticalBudgetConfig((organization?.settings as Record<string, unknown> | null)?.opticalBudget);
  const traceEndpoints: TraceEndpoint[] = endpoints.map(({ id, strandId, end, strand, asset, customerId }) => ({
    id, strandId, end, cableCode: strand.cable.code, strandNumber: strand.number, cableId: strand.cable.id, asset, customerId,
  }));
  const traceConnections = connections.map((c) => ({ endpointAId: c.endpointAId, endpointBId: c.endpointBId, status: c.status, box: c.asset }));

  // Trace every served port first, then load all cables on those routes in one query.
  // The graph is built once for the organization and reused for every customer.
  const tracer = createServiceTracer(traceEndpoints, traceConnections, splitters);
  const findDropEnd = indexCustomerDropEnds(traceEndpoints);
  const routesByCustomer = new Map<string, ServiceTrace[]>();
  for (const customer of customers) {
    const traces = [];
    for (const port of customer.ports) {
      if (!port.dropStrandId) continue;
      const start = findDropEnd(customer.id, port.dropStrandId);
      if (start) traces.push(tracer.trace(start.id));
    }
    routesByCustomer.set(customer.id, traces);
  }
  const cableIds = Array.from(new Set([...routesByCustomer.values()].flat().flatMap((t) => routeCableIds(t.route))));
  const cables = cableIds.length
    ? await prisma.asset.findMany({ where: { organizationId, id: { in: cableIds } }, select: { id: true, geometry: true, properties: true } })
    : [];
  const cableById = new Map(cables.map((c) => [c.id, c]));

  const summary: SlaForecastJobSummary = {
    runId, organizationId, horizonDays, customers: customers.length, updated: 0, unchanged: 0,
    risks: { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0, UNKNOWN: 0 },
  };

  for (const customer of customers) {
    const forecasts = (routesByCustomer.get(customer.id) ?? []).map((trace) => {
      // Only a complete path to a PoP gives a trustworthy budget.
      if (trace.status !== "CONNECTED") return forecastSlaRisk([], horizonDays, config.warningMarginDb);
      const path = buildBudgetPath(trace.route, cableById);
      const budgets = [calculateOpticalBudget(path, config, "DOWNSTREAM"), calculateOpticalBudget(path, config, "UPSTREAM")];
      return forecastSlaRisk(budgets, horizonDays, config.warningMarginDb);
    });
    const { risk } = worstForecast(forecasts, horizonDays);
    summary.risks[risk] += 1;
    if (customer.slaRiskScore === risk) { summary.unchanged += 1; continue; }
    await prisma.$transaction(async (tx) => {
      await tx.customer.update({ where: { id: customer.id }, data: { slaRiskScore: risk } });
      if (riskElevated(customer.slaRiskScore, risk)) {
        await enqueueWebhookEvent(tx, organizationId, "sla.riskElevated", {
          customerId: customer.id, accountRef: customer.accountRef, name: customer.name, oldRisk: customer.slaRiskScore, newRisk: risk, forecastDays: horizonDays,
        });
      }
    });
    summary.updated += 1;
  }

  await prisma.auditEvent.create({
    data: {
      organizationId,
      action: AUDIT.P5_SLA_FORECAST_JOB_COMPLETED,
      entityType: "Organization",
      entityId: organizationId,
      details: summary as unknown as Prisma.InputJsonObject,
    },
  });
  return summary;
}
