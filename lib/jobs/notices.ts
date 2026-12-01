import type { FieldJobStatus, Prisma } from "@prisma/client";
import { inQuietHours } from "@/lib/nms/messages";
import type { ChannelSenders, OutgoingMessage } from "@/lib/nms/notify";
import { escapeTelegram } from "@/lib/nms/telegram";
import { prisma } from "@/lib/prisma";

/**
 * Telling technicians about their jobs (2026-12-01), on Telegram (their private chat with the bot,
 * linked under Alert settings) or else by e-mail:
 *   ASSIGNED     a job was given to them (new, reassigned, or a survey / installation set on a request)
 *   UNASSIGNED   a job was taken off them (given to someone else, or to nobody)
 *   CANCELLED    their job was cancelled (or its connection request closed)
 *   RESCHEDULED  the time of their job changed
 * Queued when the change is saved (queueJobNotices), sent by the notifier after SEND_DELAY_MS:
 * each notice is checked against the job as it is then, so a change undone in the meantime is not
 * sent, and several for one person become one message. Nobody is told about their own change.
 * Quiet hours hold the message until they end (not dropped); after a day it is dropped.
 */

export const SEND_DELAY_MS = 60_000;
const GIVE_UP_MS = 24 * 3_600_000;
const OPEN = new Set<FieldJobStatus>(["OPEN", "ASSIGNED", "EN_ROUTE", "ON_SITE"]);

export type JobState = { assignedToId: string | null; status: FieldJobStatus; scheduledAt: Date | null };
export type NoticeKind = "ASSIGNED" | "UNASSIGNED" | "CANCELLED" | "RESCHEDULED";

/** Who to tell what, from the job before and after a change (before = null: just created). */
export function noticesFor(before: JobState | null, after: JobState, actorId: string | null): Array<{ userId: string; kind: NoticeKind }> {
  const out: Array<{ userId: string; kind: NoticeKind }> = [];
  const wasOpen = !!before && OPEN.has(before.status);
  const isOpen = OPEN.has(after.status);
  if (after.status === "CANCELLED" && before && wasOpen) {
    if (before.assignedToId) out.push({ userId: before.assignedToId, kind: "CANCELLED" });
  } else if (after.status !== "DONE") {
    if (after.assignedToId && isOpen && after.assignedToId !== before?.assignedToId) out.push({ userId: after.assignedToId, kind: "ASSIGNED" });
    if (before?.assignedToId && wasOpen && before.assignedToId !== after.assignedToId) out.push({ userId: before.assignedToId, kind: "UNASSIGNED" });
    if (after.assignedToId && before?.assignedToId === after.assignedToId && isOpen && (before.scheduledAt?.getTime() ?? null) !== (after.scheduledAt?.getTime() ?? null)) out.push({ userId: after.assignedToId, kind: "RESCHEDULED" });
  }
  return out.filter((n) => n.userId !== actorId);
}

type Db = Prisma.TransactionClient | typeof prisma;

/** Queue the notices a change calls for (inside the change's transaction where there is one). */
export async function queueJobNotices(db: Db, organizationId: string, jobId: bigint, before: JobState | null, after: JobState, actorId: string | null) {
  const notices = noticesFor(before, after, actorId);
  if (notices.length) await db.fieldJobNotice.createMany({ data: notices.map((n) => ({ organizationId, jobId, userId: n.userId, kind: n.kind })) });
  return notices.length;
}

type Job = { id: bigint; title: string; status: FieldJobStatus; assignedToId: string | null; scheduledAt: Date | null; address: string | null };

/** Is the notice still true of the job now? (Undone changes are not sent.) */
export function stillTrue(kind: string, userId: string, job: Job) {
  if (kind === "ASSIGNED" || kind === "RESCHEDULED") return job.assignedToId === userId && OPEN.has(job.status);
  if (kind === "UNASSIGNED") return job.assignedToId !== userId && job.status !== "CANCELLED";
  if (kind === "CANCELLED") return job.status === "CANCELLED";
  return false;
}

const when = (d: Date | null, timeZone: string) => (d ? new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d) : null);

/** One line per job for the message (the strongest news per job: a new job beats a new time). */
export function noticeLines(items: Array<{ kind: string; job: Job }>, timeZone: string) {
  const rank: Record<string, number> = { ASSIGNED: 3, CANCELLED: 2, UNASSIGNED: 2, RESCHEDULED: 1 };
  const best = new Map<string, { kind: string; job: Job }>();
  for (const i of items) { const k = i.job.id.toString(); const b = best.get(k); if (!b || rank[i.kind] > rank[b.kind]) best.set(k, i); }
  return [...best.values()].map(({ kind, job }) => {
    const at = when(job.scheduledAt, timeZone);
    const place = [at, job.address].filter(Boolean).join(" · ");
    const text = kind === "ASSIGNED" ? `New job #${job.id}: ${job.title}${place ? ` (${place})` : ""}`
      : kind === "RESCHEDULED" ? `New time for job #${job.id}: ${job.title}: ${at ?? "no time set now"}`
      : kind === "CANCELLED" ? `Cancelled: job #${job.id} ${job.title}`
      : `Taken off your list: job #${job.id} ${job.title}`;
    return { kind, jobId: job.id.toString(), text };
  });
}

/** Send what is due (notifier, every few seconds). */
export async function sendJobNotices(senders: ChannelSenders, options: { now?: Date; appUrl?: string | null; organizationId?: string } = {}) {
  const now = options.now ?? new Date();
  const appUrl = (options.appUrl ?? process.env.APP_URL?.trim() ?? "").replace(/\/$/, "") || null;
  const due = await prisma.fieldJobNotice.findMany({
    where: { notifiedAt: null, createdAt: { lte: new Date(now.getTime() - SEND_DELAY_MS) }, ...(options.organizationId ? { organizationId: options.organizationId } : {}) },
    include: { job: { select: { id: true, title: true, status: true, assignedToId: true, scheduledAt: true, address: true } },
      user: { select: { id: true, email: true, isActive: true, nmsAlertPreference: true } } },
    orderBy: { id: "asc" }, take: 500,
  });
  const byUser = new Map<string, typeof due>();
  for (const n of due) byUser.set(n.userId, [...(byUser.get(n.userId) ?? []), n]);
  const result = { sent: 0, skipped: 0, failed: 0, held: 0 };
  // Older than a day (e.g. the notifier was not running): no longer news, dropped.
  const stale = due.filter((n) => now.getTime() - n.createdAt.getTime() > GIVE_UP_MS);
  if (stale.length) {
    await prisma.fieldJobNotice.updateMany({ where: { id: { in: stale.map((n) => n.id) } }, data: { notifiedAt: now, status: "SKIPPED" } });
    result.skipped += stale.length;
    for (const [userId, list] of byUser) { const fresh = list.filter((n) => !stale.includes(n)); if (fresh.length) byUser.set(userId, fresh); else byUser.delete(userId); }
  }
  for (const list of byUser.values()) {
    const { user } = list[0];
    const prefs = user.nmsAlertPreference;
    const mark = (ids: bigint[], status: string, channel: string | null = null) => prisma.fieldJobNotice.updateMany({ where: { id: { in: ids } }, data: { notifiedAt: now, status, channel } });
    // A job given and taken back (or cancelled) before they heard of it: nothing to tell.
    const unheard = new Set(list.filter((n) => n.kind === "ASSIGNED").map((n) => n.jobId.toString()));
    const live = list.filter((n) => stillTrue(n.kind, n.userId, n.job) && !((n.kind === "UNASSIGNED" || n.kind === "CANCELLED") && unheard.has(n.jobId.toString())));
    const undone = list.filter((n) => !live.includes(n));
    if (undone.length) { await mark(undone.map((n) => n.id), "SKIPPED"); result.skipped += undone.length; }
    if (!live.length) continue;
    const ids = live.map((n) => n.id);
    if (!user.isActive) { await mark(ids, "SKIPPED"); result.skipped += ids.length; continue; }
    // Quiet hours: wait (a day at most).
    if (prefs && inQuietHours(prefs.quietStart, prefs.quietEnd, prefs.timeZone, now)) {
      const old = live.filter((n) => now.getTime() - n.createdAt.getTime() > GIVE_UP_MS);
      if (old.length) { await mark(old.map((n) => n.id), "SKIPPED"); result.skipped += old.length; }
      result.held += live.length - old.length;
      continue;
    }
    const telegram = (prefs?.telegram ?? true) && prefs?.telegramChatId && senders.TELEGRAM ? { name: "TELEGRAM", send: senders.TELEGRAM, address: prefs.telegramChatId } : null;
    const email = (prefs?.email ?? true) && user.email && senders.EMAIL ? { name: "EMAIL", send: senders.EMAIL, address: user.email } : null;
    const channel = telegram ?? email;
    if (!channel) { await mark(ids, "SKIPPED"); result.skipped += ids.length; continue; }

    const lines = noticeLines(live.map((n) => ({ kind: n.kind, job: n.job })), prefs?.timeZone ?? "Africa/Lagos");
    const assigned = lines.filter((l) => l.kind === "ASSIGNED");
    const title = lines.length === 1 ? lines[0].text : `${lines.length} changes to your jobs`;
    const link = appUrl ? `${appUrl}/field${lines.length === 1 && lines[0].kind !== "UNASSIGNED" && lines[0].kind !== "CANCELLED" ? `?job=${lines[0].jobId}` : ""}` : null;
    const body = lines.length === 1 ? [] : lines.slice(0, 12).map((l) => l.text);
    const message: OutgoingMessage = {
      subject: `[FiberOps jobs] ${title}`,
      text: [title, ...body, link && `Open your jobs: ${link}`].filter(Boolean).join("\n"),
      html: `<p><strong>${escapeHtml(title)}</strong></p>${body.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}${link ? `<p><a href="${escapeHtml(link)}">Open your jobs</a></p>` : ""}`,
      telegramHtml: [`${assigned.length ? "🧰" : "📋"} <b>${escapeTelegram(title)}</b>`, ...body.map(escapeTelegram), link && `<a href="${escapeTelegram(link)}">Open your jobs</a>`].filter(Boolean).join("\n"),
      whatsapp: { "1": "Jobs", "2": title, "3": body[0] ?? "" },
      alarmId: null, ackable: false,
    };
    try {
      await channel.send(channel.address, message);
      await mark(ids, "SENT", channel.name);
      result.sent += ids.length;
    } catch {
      await mark(ids, "FAILED", channel.name);
      result.failed += ids.length;
    }
  }
  return result;
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
