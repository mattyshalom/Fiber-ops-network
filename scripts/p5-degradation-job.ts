import "dotenv/config";
import { flags } from "@/lib/feature-flags";
import { runDegradationForAllOrganizations } from "@/lib/p5/jobs";
import { prisma } from "@/lib/prisma";

/**
 * One-shot P5 closure degradation recompute for every organization.
 * Normally run by the nightly worker (npm run p5:nightly-worker); this script
 * is for manual runs:  npm run p5:degradation
 * Skipped unless P5_DEGRADATION_JOB_ENABLED=true.
 */
async function main() {
  if (!flags.p5DegradationJob) {
    console.info("P5 degradation job is disabled (set P5_DEGRADATION_JOB_ENABLED=true). Nothing to do.");
    return;
  }
  await runDegradationForAllOrganizations();
  console.info("P5 degradation job complete.");
}

main()
  .catch((error) => {
    console.error("P5 degradation job failed.", error instanceof Error ? error.message : "Unknown error.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
