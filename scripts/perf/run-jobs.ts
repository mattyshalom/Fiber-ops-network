/**
 * Times the P5 nightly jobs against the synthetic performance database.
 *
 *   DATABASE_URL=.../fiberops_perf npx tsx scripts/perf/run-jobs.ts
 *
 * Each job runs PERF_JOB_RUNS times (default 3) over every organization. The
 * first run writes a result for every closure/customer (cold); later runs find
 * nothing changed (steady state, the normal nightly case). Prints JSON.
 */
import "dotenv/config";
import { runDegradationJob, runSlaForecastJob } from "@/lib/p5/jobs";
import { prisma } from "@/lib/prisma";

const dbName = new URL((process.env.DATABASE_URL ?? "").replace(/^postgres(ql)?:/, "http:")).pathname.slice(1);
if (!dbName.endsWith("_perf")) { console.error(`Refusing to run against "${dbName}" (must end in _perf).`); process.exit(1); }
const RUNS = Number(process.env.PERF_JOB_RUNS ?? 3);

async function timeAllOrgs<T>(orgIds: string[], job: (id: string) => Promise<T>) {
  const perOrg: number[] = [];
  const results: T[] = [];
  const started = performance.now();
  for (const id of orgIds) {
    const t = performance.now();
    results.push(await job(id));
    perOrg.push(performance.now() - t);
  }
  return { totalMs: Math.round(performance.now() - started), maxOrgMs: Math.round(Math.max(...perOrg)), results };
}

async function main() {
  const orgIds = (await prisma.organization.findMany({ select: { id: true }, orderBy: { name: "asc" } })).map((o) => o.id);
  // Start from a clean slate so run 1 is a true cold run.
  await prisma.$executeRaw`UPDATE "Asset" SET properties = jsonb_set(properties::jsonb, '{closure}', (properties::jsonb->'closure') - 'degradationPct' - 'degradationBand' - 'degradationComputedAt') WHERE type = 'CLOSURE'`;
  await prisma.customer.updateMany({ data: { slaRiskScore: "UNKNOWN" } });

  const degradation = [];
  for (let run = 1; run <= RUNS; run += 1) {
    const { totalMs, maxOrgMs, results } = await timeAllOrgs(orgIds, (id) => runDegradationJob(id));
    degradation.push({
      run, totalMs, maxOrgMs,
      closures: results.reduce((s, r) => s + r.closures, 0),
      updated: results.reduce((s, r) => s + r.updated, 0),
      bands: results.reduce((acc, r) => { for (const [k, v] of Object.entries(r.bands)) acc[k] = (acc[k] ?? 0) + v; return acc; }, {} as Record<string, number>),
    });
  }
  const sla = [];
  for (let run = 1; run <= RUNS; run += 1) {
    const { totalMs, maxOrgMs, results } = await timeAllOrgs(orgIds, (id) => runSlaForecastJob(id, 90));
    sla.push({
      run, totalMs, maxOrgMs,
      customers: results.reduce((s, r) => s + r.customers, 0),
      updated: results.reduce((s, r) => s + r.updated, 0),
      risks: results.reduce((acc, r) => { for (const [k, v] of Object.entries(r.risks)) acc[k] = (acc[k] ?? 0) + v; return acc; }, {} as Record<string, number>),
    });
  }
  console.log(JSON.stringify({ organizations: orgIds.length, degradation, sla }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
