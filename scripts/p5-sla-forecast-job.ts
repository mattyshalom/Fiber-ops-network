import "dotenv/config";
import { flags } from "@/lib/feature-flags";
import { runSlaForecastForAllOrganizations } from "@/lib/p5/jobs";
import { parseHorizonDays } from "@/lib/p5/sla-risk";
import { prisma } from "@/lib/prisma";

/**
 * One-shot P5 customer SLA risk forecast for every organization.
 * Normally run by the nightly worker (npm run p5:nightly-worker); this script
 * is for manual runs:  npm run p5:sla-forecast
 * Horizon (30, 60 or 90 days) from P5_SLA_HORIZON_DAYS, default 90.
 * Skipped unless P5_SLA_FORECAST_ENABLED=true.
 */
async function main() {
  if (!flags.p5SlaForecastJob) {
    console.info("P5 SLA forecast job is disabled (set P5_SLA_FORECAST_ENABLED=true). Nothing to do.");
    return;
  }
  await runSlaForecastForAllOrganizations(parseHorizonDays(process.env.P5_SLA_HORIZON_DAYS));
  console.info("P5 SLA forecast job complete.");
}

main()
  .catch((error) => {
    console.error("P5 SLA forecast job failed.", error instanceof Error ? error.message : "Unknown error.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
