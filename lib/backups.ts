import type { BackupRun } from "@prisma/client";
import { inQuietHours } from "@/lib/nms/messages";
import type { ChannelSenders, OutgoingMessage } from "@/lib/nms/notify";
import { escapeTelegram } from "@/lib/nms/telegram";
import { prisma } from "@/lib/prisma";

/**
 * Database backups as the app sees them (2026-12-01). The backups themselves are taken by
 * scripts/db-backup.sh in the "backup" service, which records every backup and restore test in
 * BackupRun. Here: how healthy they are (platform console) and alerts to the platform operator
 * (notifier) when one fails, a copy to the second location fails, or no good backup for a day.
 */

/** A nightly backup older than this is late (a day plus slack for a slow night). */
export const LATE_AFTER_MS = 26 * 3_600_000;
/** The restore test runs weekly; older than this it is overdue. */
export const TEST_DUE_AFTER_MS = 8 * 24 * 3_600_000;
/** Failures older than this are not alerted any more (e.g. the notifier was off for days). */
const ALERT_WINDOW_MS = 2 * 24 * 3_600_000;
const LATE_REPEAT_MS = 24 * 3_600_000;

type Run = Pick<BackupRun, "kind" | "ok" | "finishedAt" | "copyOk" | "detail" | "file">;
export type BackupState = "ok" | "late" | "failed" | "never";
export type TestState = "ok" | "failed" | "due" | "never";
export type CopyState = "ok" | "failed" | "off";

export type BackupHealth = {
  state: BackupState; test: TestState; copy: CopyState;
  lastGood: Date | null; lastTest: Date | null;
  /** Plain-words problems, worst first; empty when all is well. */
  problems: string[];
};

/** Health from the newest runs (any order). */
export function backupHealth(runs: Run[], now = new Date()): BackupHealth {
  const newest = (list: Run[]) => list.reduce<Run | null>((a, r) => (!a || r.finishedAt > a.finishedAt ? r : a), null);
  const backups = runs.filter((r) => r.kind === "BACKUP");
  const lastBackup = newest(backups);
  const lastGoodRun = newest(backups.filter((r) => r.ok));
  const lastTestRun = newest(runs.filter((r) => r.kind === "RESTORE_TEST"));
  const age = (d: Date | null | undefined) => (d ? now.getTime() - d.getTime() : Infinity);

  const state: BackupState = !lastBackup ? "never"
    : !lastBackup.ok ? "failed"
    : age(lastGoodRun?.finishedAt) > LATE_AFTER_MS ? "late" : "ok";
  const test: TestState = !lastTestRun ? "never" : !lastTestRun.ok ? "failed" : age(lastTestRun.finishedAt) > TEST_DUE_AFTER_MS ? "due" : "ok";
  const copy: CopyState = lastGoodRun?.copyOk === true ? "ok" : lastGoodRun?.copyOk === false ? "failed" : "off";

  const problems: string[] = [];
  if (state === "never") problems.push("No backup has been recorded. Start the backup service (setup guide, section 11).");
  if (state === "failed") problems.push(`The last backup failed${lastBackup?.detail ? `: ${lastBackup.detail}` : ""}.`);
  if (state !== "never" && age(lastGoodRun?.finishedAt) > LATE_AFTER_MS) problems.push(lastGoodRun ? `No good backup for ${hoursText(age(lastGoodRun.finishedAt))}.` : "There has never been a good backup.");
  if (copy === "failed") problems.push("The last backup was not copied to the second location.");
  if (copy === "off" && state !== "never") problems.push("Backups are only on this computer: set up a second location.");
  if (test === "failed") problems.push(`The last restore test failed${lastTestRun?.detail ? `: ${lastTestRun.detail}` : ""}.`);
  if (test === "due") problems.push("The weekly restore test is overdue.");
  if (test === "never" && state !== "never") problems.push("No restore test yet (it runs weekly after a backup, or by hand).");
  return { state, test, copy, lastGood: lastGoodRun?.finishedAt ?? null, lastTest: lastTestRun?.finishedAt ?? null, problems };
}

function hoursText(ms: number) {
  const h = Math.floor(ms / 3_600_000);
  return h >= 48 ? `${Math.floor(h / 24)} days` : `${h} hours`;
}

/** For the platform console: health and the last 30 runs. */
export async function backupStatus(now = new Date()) {
  const runs = await prisma.backupRun.findMany({ orderBy: { finishedAt: "desc" }, take: 30 });
  // Health also needs the last good backup and the last test even if they are older than the list.
  const [lastGood, lastTest] = await Promise.all([
    prisma.backupRun.findFirst({ where: { kind: "BACKUP", ok: true }, orderBy: { finishedAt: "desc" } }),
    prisma.backupRun.findFirst({ where: { kind: "RESTORE_TEST" }, orderBy: { finishedAt: "desc" } }),
  ]);
  const health = backupHealth([...runs, ...(lastGood ? [lastGood] : []), ...(lastTest ? [lastTest] : [])], now);
  return {
    health,
    runs: runs.map((r) => ({ id: r.id.toString(), kind: r.kind, ok: r.ok, startedAt: r.startedAt, finishedAt: r.finishedAt, file: r.file,
      bytes: r.bytes === null ? null : Number(r.bytes), copyOk: r.copyOk, detail: r.detail, counts: r.counts })),
  };
}

/** Who hears about backups: active platform administrators of the platform's own organization. */
async function operators() {
  return prisma.user.findMany({
    where: { role: "PLATFORM_ADMIN", isActive: true, organization: { isPlatform: true, suspendedAt: null } },
    select: { id: true, email: true, nmsAlertPreference: true },
  });
}

/** What the alert says about one failed run. */
export function failureText(run: Run) {
  const when = run.kind === "RESTORE_TEST" ? "The weekly restore test failed" : run.ok && run.copyOk === false ? "Last night's backup was not copied to the second location" : "Last night's database backup failed";
  return `${when}${run.detail ? `: ${run.detail}` : "."}`;
}

/**
 * Alerts to the platform operator (run by the notifier each cycle). Failed runs (or failed copies)
 * from the last two days are alerted once each; "no good backup for over a day" at most daily, and
 * only once backups have been set up (a server that never recorded one is left alone). Quiet hours
 * hold the alert until they end.
 */
export async function sendBackupAlerts(senders: ChannelSenders, now = new Date()) {
  const result = { sent: 0, failed: 0, errors: [] as string[] };
  const failures = await prisma.backupRun.findMany({
    where: { alertedAt: null, finishedAt: { gte: new Date(now.getTime() - ALERT_WINDOW_MS) }, OR: [{ ok: false }, { copyOk: false }] },
    orderBy: { finishedAt: "asc" }, take: 20,
  });
  const lines = failures.map(failureText);
  let late: string | null = null;
  const lastGood = await prisma.backupRun.findFirst({ where: { kind: "BACKUP", ok: true }, orderBy: { finishedAt: "desc" }, select: { finishedAt: true } });
  const anyRun = lastGood ?? await prisma.backupRun.findFirst({ select: { id: true } });
  const lateFor = lastGood ? now.getTime() - lastGood.finishedAt.getTime() : Infinity;
  if (anyRun && lateFor > LATE_AFTER_MS) {
    const recent = await prisma.backupAlert.findFirst({ where: { kind: "LATE", sentAt: { gte: new Date(now.getTime() - LATE_REPEAT_MS) } } });
    if (!recent) late = lastGood ? `No good database backup for ${hoursText(lateFor)}. Check that the backup service is running.` : "There has never been a good database backup. Check the backup service.";
  }
  if (late) lines.push(late);
  if (!lines.length) return result;

  const people = await operators();
  const appUrl = (process.env.APP_URL?.trim() ?? "").replace(/\/$/, "");
  const title = lines.length === 1 ? lines[0] : `${lines.length} problems with database backups`;
  const body = lines.length === 1 ? [] : lines;
  const message: OutgoingMessage = {
    subject: `[FiberOps backups] ${title}`,
    text: [title, ...body, appUrl && `Platform console: ${appUrl}`].filter(Boolean).join("\n"),
    html: `<p><strong>${escapeHtml(title)}</strong></p>${body.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}${appUrl ? `<p><a href="${escapeHtml(appUrl)}">Open FiberOps</a></p>` : ""}`,
    telegramHtml: [`💾 <b>${escapeTelegram(title)}</b>`, ...body.map((l) => `• ${escapeTelegram(l)}`)].join("\n"),
    whatsapp: { "1": "Backups", "2": title, "3": body[0] ?? "" },
    alarmId: null, ackable: false,
  };
  let reached = 0; let held = 0;
  for (const user of people) {
    const prefs = user.nmsAlertPreference;
    if (prefs && inQuietHours(prefs.quietStart, prefs.quietEnd, prefs.timeZone, now)) { held++; continue; }
    const channel = (prefs?.telegram ?? true) && prefs?.telegramChatId && senders.TELEGRAM ? { send: senders.TELEGRAM, address: prefs.telegramChatId }
      : (prefs?.email ?? true) && user.email && senders.EMAIL ? { send: senders.EMAIL, address: user.email } : null;
    if (!channel) continue;
    try { await channel.send(channel.address, message); reached++; result.sent++; } catch (error) {
      result.failed++;
      // Why it failed (no address or secret in it), so the notifier log says what to fix.
      result.errors.push(`${channel.send === senders.TELEGRAM ? "Telegram" : "e-mail"}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // Marked once anyone heard it; held for quiet hours (nobody reached yet) it is tried again later.
  if (reached || (!held && !result.failed)) {
    if (failures.length) await prisma.backupRun.updateMany({ where: { id: { in: failures.map((f) => f.id) } }, data: { alertedAt: now } });
    if (late) await prisma.backupAlert.create({ data: { kind: "LATE", sentAt: now, detail: late } });
  }
  return result;
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
