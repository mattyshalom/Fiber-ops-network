import "dotenv/config";
import snmp from "net-snmp";
import { flags } from "@/lib/feature-flags";
import { clearTrapCache, handleTrap, pruneTraps, saveTrapStats, type TrapPdu, type TrapStats } from "@/lib/nms/traps";
import { prisma } from "@/lib/prisma";
import { acquireWorkerLease } from "@/lib/worker-lease";

/**
 * SNMP trap receiver (docs/p13-operations-platform-plan.md T8). Listens on UDP NMS_TRAP_PORT
 * (default 1162: port 162 needs root, so Docker maps host 162 → 1162). A trap is accepted only
 * from a monitored device's management address with that device's v2c community; it makes FiberOps
 * read the device at once (lib/nms/traps.ts). It never sends anything to a device except the
 * acknowledgement an SNMP inform asks for.
 *
 * Local:   NMS_ENABLED=true npm run nms-traps
 * Docker:  the nms-traps Compose service.
 */
const port = Number(process.env.NMS_TRAP_PORT) || 1162;
/** Listen on one address only (e.g. the management interface); all addresses when unset. */
const address = process.env.NMS_TRAP_ADDRESS?.trim() || undefined;
let stopRequested = false;
let wake: (() => void) | undefined;
const stop = () => { stopRequested = true; wake?.(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

async function main() {
  const lease = await acquireWorkerLease("nms-traps");
  if (!lease) { process.exitCode = 1; await prisma.$disconnect(); return; }
  if (!flags.nms) {
    console.info("[nms-traps] NMS_ENABLED is off. Idle until stopped.");
    // Node exits when only a pending promise remains; keep the process alive, as the other
    // workers do, or Compose restarts it in a loop against its own unreleased lease.
    const keepAlive = setInterval(() => {}, 1 << 30);
    await new Promise<void>((resolve) => { wake = resolve; });
    clearInterval(keepAlive);
    await lease.release(); await prisma.$disconnect(); return;
  }
  const stats: TrapStats = { port, startedAt: new Date().toISOString(), lastAt: null, accepted: 0, rejected: 0, recentRejected: [] };
  let dirty = true;
  // Authorization is ours (address + the device's own community), so the library accepts all and
  // tells us the community.
  const receiver = snmp.createReceiver({ port, address, disableAuthorization: true, includeAuthentication: true, transport: "udp4" }, (error: Error | null, notification?: { pdu: TrapPdu; rinfo: { address: string } }) => {
    if (error || !notification) { if (error) console.error("[nms-traps] Bad message:", error.message); return; }
    void handleTrap(notification.pdu, notification.rinfo.address).then((r) => {
      stats.lastAt = new Date().toISOString(); dirty = true;
      if (r.accepted) { stats.accepted++; return; }
      stats.rejected++;
      stats.recentRejected = [{ address: notification.rinfo.address, at: stats.lastAt, why: r.why ?? "" }, ...stats.recentRejected.filter((x) => x.address !== notification.rinfo.address)].slice(0, 10);
    }).catch((e) => console.error("[nms-traps] Handling failed:", e instanceof Error ? e.message : e));
  });
  console.info(`[nms-traps] Listening for SNMP traps on UDP ${address ?? "*"}:${port}.`);
  let pruneAt = 0;
  while (!stopRequested) {
    if (dirty) { dirty = false; await saveTrapStats(stats).catch(() => { dirty = true; }); }
    if (Date.now() - pruneAt > 3_600_000) { pruneAt = Date.now(); const n = await pruneTraps().catch(() => 0); if (n) console.info(`[nms-traps] Removed ${n} traps older than 30 days.`); clearTrapCache(); }
    await new Promise<void>((resolve) => { const t = setTimeout(resolve, 10_000); wake = () => { clearTimeout(t); resolve(); }; });
  }
  receiver.close();
  await lease.release();
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error("[nms-traps] Failed.", error instanceof Error ? error.message : error);
  await prisma.$disconnect();
  process.exitCode = 1;
});
