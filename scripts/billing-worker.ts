/**
 * Billing worker (docs/p9-billing.md): carries out queued router actions —
 * disconnects, speed changes, static-IP suspension — with retries. B3 adds
 * renewals, grace and suspension; B4 Paystack reconciliation. Plain script,
 * no Redis, like nms-poller.
 *
 *   BILLING_ENABLED=true npm run billing-worker
 */
import { runDue } from "@/lib/billing/enforce";
import { flags } from "@/lib/feature-flags";
import { prisma } from "@/lib/prisma";

const CYCLE_MS = Number(process.env.BILLING_CYCLE_MS ?? 2000);
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stopping = true; });

async function main() {
  if (!flags.billing) {
    console.log("[billing] BILLING_ENABLED is not true; the worker is idle.");
    while (!stopping) await new Promise((r) => setTimeout(r, 60_000));
    return;
  }
  console.log(`[billing] Worker started: router actions every ${CYCLE_MS / 1000} s.`);
  while (!stopping) {
    const started = Date.now();
    try {
      const { due, finished } = await runDue(50);
      if (due) console.log(`[billing] ${due} router action(s) due, ${finished} finished.`);
    } catch (error) {
      console.error("[billing] cycle failed:", error instanceof Error ? error.message : error);
    }
    await new Promise((r) => setTimeout(r, Math.max(200, CYCLE_MS - (Date.now() - started))));
  }
}

main().finally(() => prisma.$disconnect());
