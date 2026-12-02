import "dotenv/config";
import { prunePingEvents, runPingWatchCycle } from "@/lib/nms/ping-watch";
import { flags } from "@/lib/feature-flags";
import { runOntCycle } from "@/lib/nms/onts";
import { runIpamCycle } from "@/lib/ipam/collect";
import { runIpamAlarmCycle } from "@/lib/ipam/alarms";
import { runConfigBackups } from "@/lib/config-backup/service";
import { runNeighborCycle } from "@/lib/nms/neighbors";
import { nextIsolation, probeManagementNetwork, PROBE_EVERY_MS, saveIsolation, START } from "@/lib/nms/isolation";
import { pruneSamples, runPollCycle } from "@/lib/nms/poller";
import { pruneRollups, runRollups } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";
import { acquireWorkerLease } from "@/lib/worker-lease";

/**
 * NMS poller (docs/p7-nms.md): every NMS_CYCLE_MS (default 5 s) it polls the
 * devices that are due (each device has its own interval, default 60 s), up to
 * NMS_CONCURRENCY at once, and once an hour deletes graph samples older than
 * NMS_SAMPLE_RETENTION_HOURS. Every 5 minutes it summarises samples per hour and
 * per day for long graphs and reports (lib/nms/rollups.ts). Devices are claimed before polling, so running
 * two copies does not poll a device twice.
 *
 * Local:   npm run nms-poller   (alongside npm run dev)
 * Docker:  the nms-poller Compose service. It must be able to reach the
 *          management network.
 */
const cycleMs = Math.max(1000, Number(process.env.NMS_CYCLE_MS) || 5000);
const concurrency = Math.min(64, Math.max(1, Number(process.env.NMS_CONCURRENCY) || 16));
const retentionHours = Math.max(1, Number(process.env.NMS_SAMPLE_RETENTION_HOURS) || 48);
const PRUNE_EVERY_MS = 3_600_000;
const ROLLUP_EVERY_MS = 5 * 60_000;

let stopRequested = false;
let wake: (() => void) | undefined;
const stop = () => { stopRequested = true; wake?.(); };
/** Off the management network (lib/nms/isolation.ts): every reading below waits while this is set. */
let isolation = START;
const paused = () => isolation.isolated;
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => { wake = undefined; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
  });
}

async function main() {
  // One running copy only: a second one would double-send or double-act (lib/worker-lease.ts).
  const lease = await acquireWorkerLease("nms-poller");
  if (!lease) { process.exitCode = 1; await prisma.$disconnect(); return; }
  if (!flags.nms) {
    console.info("[nms] NMS_ENABLED is off. Idle until stopped.");
    // Node exits when only a pending promise remains; keep the process alive.
    const keepAlive = setInterval(() => {}, 1 << 30);
    await new Promise<void>((resolve) => { wake = resolve; });
    clearInterval(keepAlive);
    await prisma.$disconnect();
    return;
  }
  console.info(`[nms] Poller started: cycle ${cycleMs / 1000}s, ${concurrency} at once, samples kept ${retentionHours}h.`);
  // Is this computer on the management network? Checked first, then every PROBE_EVERY_MS.
  const probe = async () => {
    try {
      const { targets, replies } = await probeManagementNetwork();
      const next = nextIsolation(isolation, targets, replies, new Date());
      if (next.isolated && !isolation.isolated) console.warn(`[nms] None of the ${targets} device(s) answers ping: this computer seems to be off the management network. Readings paused (no alarms) until one answers.`);
      if (!next.isolated && isolation.isolated) console.info("[nms] Management network reachable again: readings resumed.");
      if (next.isolated || isolation.isolated) await saveIsolation(next);
      isolation = next;
    } catch (error) {
      console.error("[nms] Network check failed.", error instanceof Error ? error.message : error);
    }
  };
  await saveIsolation(START).catch(() => undefined);
  await probe();
  void (async () => {
    while (!stopRequested) { await new Promise((resolve) => setTimeout(resolve, PROBE_EVERY_MS)); await probe(); }
  })();
  // ONTs on OLTs: their own slow schedule, alongside (never blocking) the device polls.
  void (async () => {
    while (!stopRequested) {
      if (paused()) { await new Promise((resolve) => setTimeout(resolve, 10_000)); continue; }
      try {
        for (const r of await runOntCycle()) {
          console.info(`[nms] ${r.device} ${r.task === "hardware" ? "parts and temperatures" : `ONTs ${r.task}`}: ${r.rows} read${r.complete ? "" : ` (incomplete: ${r.error})`}${r.wentOffline || r.cameOnline ? `, ${r.wentOffline} went offline, ${r.cameOnline} came online` : ""}${r.matched ? `, ${r.matched} matched to customers` : ""}${r.alarms ? `, ${r.alarms} PON alarm change(s)` : ""}`);
        }
      } catch (error) {
        console.error("[nms] ONT cycle failed.", error instanceof Error ? error.message : error);
      }
      // Checked every 10 s (each read keeps its own schedule), so "Refresh now" and an OLT's trap
      // (T8) are acted on within seconds.
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  })();
  // IP addresses and ARP tables (docs/p13 T6): each device once an hour, read only.
  void (async () => {
    while (!stopRequested) {
      if (paused()) { await new Promise((resolve) => setTimeout(resolve, 10_000)); continue; }
      try {
        for (const r of await runIpamCycle()) console.info(r.leases !== undefined ? `[nms] ${r.device} DHCP: ${r.leases} lease(s), ${r.pools} pool(s)${r.complete ? "" : ` (${r.error})`}` : `[nms] ${r.device} IP addresses: ${r.addresses} own, ${r.arp} in ARP${r.complete ? "" : ` (incomplete: ${r.error})`}`);
      } catch (error) {
        console.error("[nms] IP address read failed.", error instanceof Error ? error.message : error);
      }
      // IP conflicts and full router pools become alarms (every 5 minutes per organization).
      try {
        for (const r of await runIpamAlarmCycle()) if (r.changes) console.info(`[nms] ${r.organization} IP alarms: ${r.alarming} problem(s) alarming, ${r.changes} alarm change(s).`);
      } catch (error) {
        console.error("[nms] IP alarm check failed.", error instanceof Error ? error.message : error);
      }
      await new Promise((resolve) => setTimeout(resolve, 60_000));
    }
  })();
  // BGP / OSPF neighbours (docs/p13 T8): routers that list them every minute, others every 30 minutes.
  void (async () => {
    while (!stopRequested) {
      if (paused()) { await new Promise((resolve) => setTimeout(resolve, 10_000)); continue; }
      try {
        for (const r of await runNeighborCycle()) if (r.alarms || !r.complete) console.info(`[nms] ${r.device} neighbours: ${r.neighbors} read${r.complete ? "" : ` (incomplete: ${r.error})`}${r.alarms ? `, ${r.alarms} alarm change(s)` : ""}`);
      } catch (error) {
        console.error("[nms] Neighbour read failed.", error instanceof Error ? error.message : error);
      }
      await new Promise((resolve) => setTimeout(resolve, 20_000));
    }
  })();
  // Configuration backup (docs/p13 T7): devices with backup on, once a night or when asked; read only.
  void (async () => {
    while (!stopRequested) {
      if (paused()) { await new Promise((resolve) => setTimeout(resolve, 10_000)); continue; }
      try {
        for (const r of await runConfigBackups()) console.info(`[nms] ${r.device} configuration backup: ${r.result.toLowerCase()}${r.error ? ` (${r.error})` : ""}`);
      } catch (error) {
        console.error("[nms] Configuration backup failed.", error instanceof Error ? error.message : error);
      }
      await new Promise((resolve) => setTimeout(resolve, 30_000));
    }
  })();
  // Ping watch (docs/p12-noc.md §12): its own quick loop, alongside the device polls.
  void (async () => {
    while (!stopRequested) {
      if (paused()) { await new Promise((resolve) => setTimeout(resolve, 5_000)); continue; }
      try {
        const changes = (await runPingWatchCycle()).filter((r) => r.changed);
        for (const c of changes) console.info(`[nms] Ping watch ${c.id}: now ${c.state}`);
      } catch (error) {
        console.error("[nms] Ping watch failed.", error instanceof Error ? error.message : error);
      }
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  })();
  let lastPrune = 0;
  let lastRollup = 0;
  while (!stopRequested) {
    try {
      // Off the management network: no device is polled, so none is marked DOWN for it.
      const outcomes = paused() ? [] : await runPollCycle({ concurrency });
      for (const outcome of outcomes) {
        if (outcome.changed) console.info(`[nms] ${outcome.name}: ${outcome.previous} -> ${outcome.state}${outcome.error ? ` (${outcome.error})` : ""}`);
        else if (outcome.skipped === "NOT_ALLOWED") console.warn(`[nms] ${outcome.name}: ${outcome.error}`);
        else if (!outcome.state && outcome.error) console.error(`[nms] ${outcome.deviceId}: poll failed: ${outcome.error}`);
      }
      // Summaries first, so samples are summarised before they are pruned.
      if (Date.now() - lastRollup > ROLLUP_EVERY_MS) {
        await runRollups().catch((error) => console.error("[nms] Summaries failed.", error instanceof Error ? error.message : error));
        lastRollup = Date.now();
      }
      if (Date.now() - lastPrune > PRUNE_EVERY_MS) {
        const old = await pruneRollups();
        if (old) console.info(`[nms] Removed ${old} summaries past their retention.`);
        await prunePingEvents().catch(() => 0);
        const removed = await pruneSamples(retentionHours);
        if (removed) console.info(`[nms] Removed ${removed} samples older than ${retentionHours}h.`);
        lastPrune = Date.now();
      }
    } catch (error) {
      console.error("[nms] Cycle failed.", error instanceof Error ? error.message : "Unknown error.");
    }
    if (stopRequested) break;
    await sleep(cycleMs);
  }
  await prisma.$disconnect();
  console.info("[nms] Poller stopped.");
}

main().catch(async (error) => {
  console.error("[nms] Poller stopped unexpectedly.", error instanceof Error ? error.message : "Unknown error.");
  await prisma.$disconnect();
  process.exitCode = 1;
});
