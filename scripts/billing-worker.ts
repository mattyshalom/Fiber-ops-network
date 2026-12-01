/**
 * Billing worker (docs/p9-billing.md): carries out queued router actions —
 * disconnects, speed changes, static-IP suspension — with retries; runs the
 * billing cycle (B3) and sends customer notices and e-mailed invoices / receipts; B4 adds Paystack checks. Plain script,
 * no Redis, like nms-poller.
 *
 *   BILLING_ENABLED=true npm run billing-worker
 */
import { sendDueDigests } from "@/lib/billing/digest";
import { planDocumentEmails, sendDocumentEmails } from "@/lib/billing/document-email";
import { runDue } from "@/lib/billing/enforce";
import { deliverOutageNotices, planOutageNotices } from "@/lib/billing/outage";
import { checkPaidRequests } from "@/lib/billing/requests";
import { sendPendingNotices } from "@/lib/billing/notices";
import { reconcilePaystack } from "@/lib/billing/paystack-credit";
import { runAllDue } from "@/lib/billing/run";
import { flags } from "@/lib/feature-flags";
import { prisma } from "@/lib/prisma";
import { acquireWorkerLease } from "@/lib/worker-lease";

const CYCLE_MS = Number(process.env.BILLING_CYCLE_MS ?? 2000);
/** Billing runs (renew, grace, suspend; dry run until switched to live in the app). */
const RUN_MS = Number(process.env.BILLING_RUN_MINUTES ?? 5) * 60_000;
let lastRun = 0;
/** Paystack reconciliation: payments whose webhook never arrived. */
const RECONCILE_MS = 15 * 60_000;
let lastReconcile = 0;
/** Daily billing summary on Telegram (checked once a minute; sent once a day). */
let lastDigestCheck = 0;
/** Outage notices: incidents checked once a minute; queued notices sent every cycle. */
let lastOutagePlan = 0;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stopping = true; });

async function main() {
  // One running copy only: a second one would double-send or double-act (lib/worker-lease.ts).
  const lease = await acquireWorkerLease("billing-worker");
  if (!lease) { process.exitCode = 1; await prisma.$disconnect(); return; }
  if (!flags.billing) {
    console.log("[billing] BILLING_ENABLED is not true; the worker is idle.");
    while (!stopping) await new Promise((r) => setTimeout(r, 60_000));
    return;
  }
  console.log(`[billing] Worker started: router actions every ${CYCLE_MS / 1000} s, billing runs every ${RUN_MS / 60_000} min.`);
  while (!stopping) {
    const started = Date.now();
    try {
      const { due, finished } = await runDue(50);
      if (due) console.log(`[billing] ${due} router action(s) due, ${finished} finished.`);
      if (Date.now() - lastRun >= RUN_MS) {
        lastRun = Date.now();
        for (const r of await runAllDue()) console.log(`[billing] ${r.mode} run: ${JSON.stringify(r.summary)}${r.tripped ? " — CIRCUIT BREAKER: suspensions stopped" : ""}`);
      }
      if (Date.now() - lastReconcile >= RECONCILE_MS) {
        lastReconcile = Date.now();
        for (const r of await reconcilePaystack()) if (r.credited || r.unmatched || r.error) console.log(`[billing] Paystack check: ${r.seen} seen, ${r.credited} credited, ${r.unmatched} unmatched${r.error ? `, error: ${r.error}` : ""}`);
      }
      if (Date.now() - lastDigestCheck >= 60_000) {
        lastDigestCheck = Date.now();
        for (const r of await sendDueDigests()) console.log(`[billing] ${r.monthly ? "Monthly revenue" : "Daily"} summary: sent to ${r.sent} Telegram chat(s)${r.error ? ` — ${r.error}` : ""}`);
      }
      if (Date.now() - lastOutagePlan >= 60_000) {
        lastOutagePlan = Date.now();
        const queued = await planOutageNotices();
        if (queued) console.log(`[billing] ${queued} outage notice(s) queued.`);
        const paid = await checkPaidRequests();
        if (paid) console.log(`[billing] ${paid} connection request(s) paid.`);
        // Invoices and receipts to e-mail (organizations that switched it on; only newer documents).
        const docs = await planDocumentEmails();
        if (docs) console.log(`[billing] ${docs} invoice / receipt e-mail(s) queued.`);
      }
      const outage = await deliverOutageNotices();
      if (outage.pending) console.log(`[billing] ${outage.pending} outage notice(s), ${outage.sent} sent.`);
      const notices = await sendPendingNotices();
      if (notices.pending) console.log(`[billing] ${notices.pending} customer notice(s), ${notices.sent} e-mailed.`);
      const documents = await sendDocumentEmails();
      if (documents.pending) console.log(`[billing] ${documents.pending} invoice / receipt e-mail(s), ${documents.sent} sent.`);
    } catch (error) {
      console.error("[billing] cycle failed:", error instanceof Error ? error.message : error);
    }
    await new Promise((r) => setTimeout(r, Math.max(200, CYCLE_MS - (Date.now() - started))));
  }
}

main().finally(() => prisma.$disconnect());
