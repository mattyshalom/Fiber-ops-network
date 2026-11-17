import "dotenv/config";
import { AUDIT } from "@/lib/audit-events";
import { flags } from "@/lib/feature-flags";
import { oldestLastRun, runDegradationForAllOrganizations, runSlaForecastForAllOrganizations } from "@/lib/p5/jobs";
import { DEFAULT_NIGHTLY_TIME, formatDailyTime, needsCatchUp, nextRunAt, parseDailyTime } from "@/lib/p5/schedule";
import { parseHorizonDays } from "@/lib/p5/sla-risk";
import { prisma } from "@/lib/prisma";

/**
 * Long-running P5 scheduler: runs the enabled prediction jobs once a day at
 * P5_NIGHTLY_AT (HH:MM, server local time — set TZ, default 02:00).
 * On start-up it catches up any job whose last run is missing or > 26 h old.
 *
 * Local:   npm run p5:nightly-worker   (alongside npm run dev)
 * Docker:  the p5-nightly-worker Compose service.
 */

const configuredTime = process.env.P5_NIGHTLY_AT;
const runTime = parseDailyTime(configuredTime) ?? DEFAULT_NIGHTLY_TIME;
const horizonDays = parseHorizonDays(process.env.P5_SLA_HORIZON_DAYS);

type Job = { name: string; enabled: boolean; auditAction: string; run: () => Promise<unknown> };
const log = (line: string) => console.info(`[p5-nightly] ${line}`);
const jobs: Job[] = [
  { name: "degradation", enabled: flags.p5DegradationJob, auditAction: AUDIT.P5_DEGRADATION_JOB_COMPLETED, run: () => runDegradationForAllOrganizations(log) },
  { name: "SLA forecast", enabled: flags.p5SlaForecastJob, auditAction: AUDIT.P5_SLA_FORECAST_JOB_COMPLETED, run: () => runSlaForecastForAllOrganizations(horizonDays, log) },
];
const enabledJobs = jobs.filter((job) => job.enabled);

let stopRequested = false;
let wake: (() => void) | undefined;
function stop() {
  stopRequested = true;
  wake?.();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

/** Sleep until `until` or until stop() is called. */
function sleepUntil(until: Date) {
  return new Promise<void>((resolve) => {
    // setTimeout overflows above ~24.8 days; a day is far below that.
    const timer = setTimeout(() => { wake = undefined; resolve(); }, Math.max(0, until.getTime() - Date.now()));
    wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
  });
}

async function runJobs(selected: Job[], reason: string) {
  for (const job of selected) {
    if (stopRequested) return;
    const started = Date.now();
    log(`Running ${job.name} job (${reason}).`);
    try {
      await job.run();
      log(`${job.name} job finished in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
    } catch (error) {
      // One failing job must not stop the other or kill the worker; it is retried next night.
      console.error(`[p5-nightly] ${job.name} job failed.`, error instanceof Error ? error.message : "Unknown error.");
    }
  }
}

async function main() {
  if (configuredTime && !parseDailyTime(configuredTime)) {
    console.warn(`[p5-nightly] Ignoring invalid P5_NIGHTLY_AT="${configuredTime}" (expected HH:MM); using ${formatDailyTime(runTime)}.`);
  }
  if (!enabledJobs.length) {
    log("No P5 jobs are enabled (P5_DEGRADATION_JOB_ENABLED / P5_SLA_FORECAST_ENABLED). Idle until stopped.");
    // A pending promise alone does not keep Node running; the interval does,
    // so the container stays up instead of exiting and being restarted.
    await new Promise<void>((resolve) => {
      const keepAlive = setInterval(() => {}, 1 << 30);
      wake = () => { clearInterval(keepAlive); wake = undefined; resolve(); };
    });
    await prisma.$disconnect();
    return;
  }
  log(`Started. Jobs: ${enabledJobs.map((j) => j.name).join(", ")}. Daily at ${formatDailyTime(runTime)} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`);

  const now = new Date();
  const overdue: Job[] = [];
  for (const job of enabledJobs) {
    if (needsCatchUp(await oldestLastRun(job.auditAction), now)) overdue.push(job);
  }
  if (overdue.length) await runJobs(overdue, "catch-up: last run missing or older than 26 h");

  while (!stopRequested) {
    const next = nextRunAt(new Date(), runTime);
    log(`Next run ${next.toString()}.`);
    await sleepUntil(next);
    if (stopRequested) break;
    await runJobs(enabledJobs, "scheduled");
  }
  await prisma.$disconnect();
  log("Stopped.");
}

main().catch(async (error) => {
  console.error("[p5-nightly] Worker stopped unexpectedly.", error instanceof Error ? error.message : "Unknown error.");
  await prisma.$disconnect();
  process.exitCode = 1;
});
