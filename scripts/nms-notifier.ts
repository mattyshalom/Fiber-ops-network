import "dotenv/config";
import { sendBackupAlerts } from "@/lib/backups";
import { notifyMentions } from "@/lib/chat/notify-mentions";
import { flags } from "@/lib/feature-flags";
import { runAlarmIncidents } from "@/lib/nms/alarm-incidents";
import { sendDueLowStockAlerts } from "@/lib/inventory-stock";
import { forgetOldSyncs } from "@/lib/jobs/offline";
import { sendJobNotices } from "@/lib/jobs/notices";
import { configuredSenders, channelStatus, deliverNotifications, planNotifications } from "@/lib/nms/notify";
import { telegramConfig } from "@/lib/nms/telegram";
import { processTelegramUpdates } from "@/lib/nms/telegram-bot";
import { prisma } from "@/lib/prisma";
import { acquireWorkerLease } from "@/lib/worker-lease";

/**
 * Notifier (docs/p7-nms.md §17, docs/p8-chat.md): every NMS_NOTIFY_MS (default
 * 5 s) it reads messages sent to the Telegram bot, plans who should be told
 * about alarms (and escalations and recoveries) and sends what is due by
 * e-mail, Telegram and WhatsApp; with team chat on, it also tells people about
 * @mentions and direct messages they have not seen for 2 minutes. Every 30 s it also opens
 * incidents from alarms for organizations that turned that on (docs/p13 T3).
 *
 * Local:   npm run nms-notifier
 * Docker:  the nms-notifier Compose service.
 */
const cycleMs = Math.max(1000, Number(process.env.NMS_NOTIFY_MS) || 5000);
let stopRequested = false;
let wake: (() => void) | undefined;
const stop = () => { stopRequested = true; wake?.(); };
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
  const lease = await acquireWorkerLease("nms-notifier");
  if (!lease) { process.exitCode = 1; await prisma.$disconnect(); return; }
  // The Telegram bot also serves customers (billing), so billing alone keeps it running.
  if (!flags.nms && !flags.chat && !flags.billing) {
    console.info("[nms-notifier] NMS_ENABLED, CHAT_ENABLED and BILLING_ENABLED are off. Idle until stopped.");
    const keepAlive = setInterval(() => {}, 1 << 30);
    await new Promise<void>((resolve) => { wake = resolve; });
    clearInterval(keepAlive);
    await prisma.$disconnect();
    return;
  }
  const status = channelStatus();
  console.info(`[nms-notifier] Started: e-mail ${status.email.configured ? "on" : "not set up"}, Telegram ${status.telegram.configured ? "on" : "not set up"}, WhatsApp ${status.whatsapp.configured ? `on (${status.whatsapp.provider})` : "not set up"}.`);
  const senders = configuredSenders();
  const telegram = telegramConfig();
  let incidentsAt = 0;
  let stockAt = 0;
  let syncTidyAt = 0;
  let backupsAt = 0;
  while (!stopRequested) {
    try {
      if (telegram) await processTelegramUpdates(telegram).catch((error) => console.error("[nms-notifier] Telegram updates:", error instanceof Error ? error.message : error));
      if (flags.nms) {
        const planned = await planNotifications();
        const result = await deliverNotifications(senders);
        if (planned || result.sent || result.failed || result.retrying) {
          console.info(`[nms-notifier] planned ${planned}; sent ${result.sent}, retrying ${result.retrying}, failed ${result.failed}, waiting for set-up ${result.waiting}.`);
        }
        if (Date.now() - incidentsAt >= 30_000) {
          incidentsAt = Date.now();
          const r = await runAlarmIncidents().catch((error) => { console.error("[nms-notifier] Incidents from alarms:", error instanceof Error ? error.message : error); return null; });
          if (r && (r.opened || r.joined || r.cleared || r.failed)) console.info(`[nms-notifier] incidents from alarms: opened ${r.opened}, joined ${r.joined}, cleared ${r.cleared}, failed ${r.failed}.`);
        }
      }
      // Low-stock message once a day (docs/p13 T11), when an organization turned it on.
      if (Date.now() - stockAt >= 60_000) {
        stockAt = Date.now();
        for (const r of await sendDueLowStockAlerts().catch((error) => { console.error("[nms-notifier] Low stock:", error instanceof Error ? error.message : error); return []; })) {
          if (r.low) console.info(`[nms-notifier] low stock: ${r.low} item(s), sent to ${r.sent} chat(s).`);
        }
      }
      // Offline job actions are remembered 30 days, so a phone's late repeat is still recognised.
      if (Date.now() - syncTidyAt >= 3_600_000) {
        syncTidyAt = Date.now();
        await forgetOldSyncs().catch((error) => console.error("[nms-notifier] Job sync tidy-up:", error instanceof Error ? error.message : error));
      }
      // Database backups: failures and "no good backup for a day" to the platform operator (lib/backups.ts).
      if (Date.now() - backupsAt >= 60_000) {
        backupsAt = Date.now();
        const b = await sendBackupAlerts(senders).catch((error) => { console.error("[nms-notifier] Backup alerts:", error instanceof Error ? error.message : error); return null; });
        if (b && (b.sent || b.failed)) console.info(`[nms-notifier] backup alerts: sent ${b.sent}, failed ${b.failed}.${b.errors.length ? ` ${[...new Set(b.errors)].join("; ")}` : ""}`);
      }
      // Technicians told about their jobs: new, taken off them, cancelled, new time (lib/jobs/notices.ts).
      const jobs = await sendJobNotices(senders).catch((error) => { console.error("[nms-notifier] Job notices:", error instanceof Error ? error.message : error); return null; });
      if (jobs && (jobs.sent || jobs.failed)) console.info(`[nms-notifier] job notices: sent ${jobs.sent}, skipped ${jobs.skipped}, failed ${jobs.failed}.`);
      if (flags.chat) {
        const mentions = await notifyMentions(senders);
        if (mentions.sent || mentions.failed) console.info(`[nms-notifier] chat mentions: sent ${mentions.sent}, held ${mentions.skipped}, failed ${mentions.failed}.`);
      }
    } catch (error) {
      console.error("[nms-notifier] Cycle failed.", error instanceof Error ? error.message : "Unknown error.");
    }
    if (stopRequested) break;
    await sleep(cycleMs);
  }
  await prisma.$disconnect();
  console.info("[nms-notifier] Stopped.");
}

main().catch(async (error) => {
  console.error("[nms-notifier] Stopped unexpectedly.", error instanceof Error ? error.message : "Unknown error.");
  await prisma.$disconnect();
  process.exitCode = 1;
});
