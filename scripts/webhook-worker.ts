import "dotenv/config";
import { flags } from "@/lib/feature-flags";
import { prisma } from "@/lib/prisma";
import { deliverDueWebhooks } from "@/lib/webhooks/deliver";
import { acquireWorkerLease } from "@/lib/worker-lease";

/**
 * Long-running webhook sender: every WEBHOOK_POLL_MS (default 5 s) it sends
 * due deliveries and schedules retries. Safe to run more than one copy.
 *
 * Local:   npm run webhook-worker   (alongside npm run dev)
 * Docker:  the webhook-worker Compose service.
 */
const pollMs = Math.max(1000, Number(process.env.WEBHOOK_POLL_MS) || 5000);
let stopRequested = false;
let wake: (() => void) | undefined;
const stop = () => { stopRequested = true; wake?.(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

async function main() {
  // One running copy only: a second one would double-send or double-act (lib/worker-lease.ts).
  const lease = await acquireWorkerLease("webhook-worker");
  if (!lease) { process.exitCode = 1; await prisma.$disconnect(); return; }
  if (!flags.p5Webhooks) {
    console.info("[webhooks] P5_WEBHOOKS_ENABLED is off. Idle until stopped.");
    // Node exits when only a pending promise remains; keep the process alive
    // so the Compose service does not restart in a loop.
    const keepAlive = setInterval(() => {}, 1 << 30);
    await new Promise<void>((resolve) => { wake = resolve; });
    clearInterval(keepAlive);
    await prisma.$disconnect();
    return;
  }
  console.info(`[webhooks] Worker started; polling every ${pollMs / 1000}s.`);
  while (!stopRequested) {
    try {
      const r = await deliverDueWebhooks();
      if (r.delivered || r.retrying || r.failed) console.info(`[webhooks] delivered ${r.delivered}, retrying ${r.retrying}, failed ${r.failed}.`);
    } catch (error) {
      console.error("[webhooks] Cycle failed.", error instanceof Error ? error.message : "Unknown error.");
    }
    if (stopRequested) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => { wake = undefined; resolve(); }, pollMs);
      wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
    });
  }
  await prisma.$disconnect();
  console.info("[webhooks] Worker stopped.");
}

main().catch(async (error) => {
  console.error("[webhooks] Worker stopped unexpectedly.", error instanceof Error ? error.message : "Unknown error.");
  await prisma.$disconnect();
  process.exitCode = 1;
});
