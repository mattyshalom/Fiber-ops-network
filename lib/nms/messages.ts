import { escapeTelegram } from "@/lib/nms/telegram";

/**
 * What an alert says, per channel (pure; unit-tested). Severity is always a
 * word, with a marker beside it, never a colour alone.
 */

export type NoticeKind = "OPENED" | "ESCALATED" | "CLEARED";
export type MessageAlarm = {
  id: string; severity: string; title: string; detail: string | null; type: string;
  openedAt: Date; clearedAt: Date | null; occurrences: number;
  deviceId: string; deviceName: string; siteName: string | null;
};
export type RenderedMessage = {
  subject: string;
  text: string;
  html: string;
  telegramHtml: string;
  /** Template variables for WhatsApp ({{1}} severity, {{2}} what happened, {{3}} details). */
  whatsapp: Record<string, string>;
};

const MARK: Record<string, string> = { CRITICAL: "🔴", MAJOR: "🟠", MINOR: "🟡", WARNING: "🔵" };
const LABEL: Record<string, string> = { CRITICAL: "Critical", MAJOR: "Major", MINOR: "Minor", WARNING: "Warning" };

function minutes(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} days`;
}

function time(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function deviceLink(appUrl: string | null, deviceId: string) {
  return appUrl ? `${appUrl.replace(/\/$/, "")}/?nmsDevice=${encodeURIComponent(deviceId)}` : null;
}

export function renderAlarmMessage(input: { kind: NoticeKind; alarm: MessageAlarm; appUrl: string | null; timeZone: string; now: Date; escalateAfterMinutes?: number | null }): RenderedMessage {
  const { kind, alarm: a, appUrl, timeZone, now } = input;
  const label = LABEL[a.severity] ?? a.severity;
  const where = [a.deviceName, a.siteName].filter(Boolean).join(" · ");
  const link = deviceLink(appUrl, a.deviceId);
  let headline: string; let marker: string; let detailLine: string;
  if (kind === "CLEARED") {
    headline = a.title.replace(/ is (down|degraded)$/, " is up again").replace(/^(High .+|Errors on .+)$/, "$1 — back to normal");
    if (headline === a.title) headline = `Cleared: ${a.title}`;
    marker = "✅";
    detailLine = `Lasted ${minutes((a.clearedAt ?? now).getTime() - a.openedAt.getTime())} (since ${time(a.openedAt, timeZone)}).`;
  } else {
    headline = a.title;
    marker = MARK[a.severity] ?? "•";
    const since = `Since ${time(a.openedAt, timeZone)}`;
    const escalated = kind === "ESCALATED" ? `Not acknowledged after ${minutes(now.getTime() - a.openedAt.getTime())}. ` : "";
    const flapping = a.occurrences >= 3 ? ` Flapping: ${a.occurrences} times recently.` : "";
    detailLine = `${escalated}${a.detail ? `${a.detail}. ` : ""}${since}.${flapping}`.replace(/\.\./g, ".");
  }
  const tag = kind === "CLEARED" ? "Recovered" : kind === "ESCALATED" ? `Escalated · ${label}` : label;
  const subject = `[${tag}] ${headline}`;
  const text = [`${marker} ${tag.toUpperCase()}: ${headline}`, where && `Device: ${where}`, detailLine, link && `Open in FiberOps: ${link}`].filter(Boolean).join("\n");
  const html = `<p style="margin:0 0 8px"><strong>${escapeHtml(`${marker} ${tag}`)}</strong></p>
<p style="margin:0 0 8px;font-size:16px"><strong>${escapeHtml(headline)}</strong></p>
${where ? `<p style="margin:0 0 4px">Device: ${escapeHtml(where)}</p>` : ""}
<p style="margin:0 0 12px">${escapeHtml(detailLine)}</p>
${link ? `<p style="margin:0"><a href="${escapeHtml(link)}">Open in FiberOps</a></p>` : ""}`;
  const telegramHtml = [`${marker} <b>${escapeTelegram(tag)}</b>: ${escapeTelegram(headline)}`, where && `📍 ${escapeTelegram(where)}`, escapeTelegram(detailLine), link && `<a href="${escapeTelegram(link)}">Open in FiberOps</a>`].filter(Boolean).join("\n");
  return { subject, text, html, telegramHtml, whatsapp: { "1": tag, "2": headline, "3": [where, detailLine].filter(Boolean).join(" — ") } };
}

/** Many alerts for one person at once (a site losing power) become one message. */
export function renderBatchMessage(items: Array<{ kind: NoticeKind; alarm: MessageAlarm }>, appUrl: string | null): RenderedMessage {
  const down = items.filter((i) => i.kind !== "CLEARED");
  const up = items.filter((i) => i.kind === "CLEARED");
  const summary = [down.length && `${down.length} new`, up.length && `${up.length} recovered`].filter(Boolean).join(", ");
  const lines = items.slice(0, 15).map(({ kind, alarm }) => `${kind === "CLEARED" ? "✅" : MARK[alarm.severity] ?? "•"} ${kind === "CLEARED" ? `Recovered: ${alarm.title}` : `${LABEL[alarm.severity] ?? alarm.severity}: ${alarm.title}`}`);
  if (items.length > 15) lines.push(`… and ${items.length - 15} more`);
  const link = appUrl ? `${appUrl.replace(/\/$/, "")}/` : null;
  const subject = `[FiberOps] ${items.length} monitoring alerts (${summary})`;
  const text = [`${items.length} monitoring alerts (${summary}):`, ...lines, link && `Open in FiberOps: ${link}`].filter(Boolean).join("\n");
  return {
    subject,
    text,
    html: `<p><strong>${escapeHtml(`${items.length} monitoring alerts (${summary})`)}</strong></p><ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>${link ? `<p><a href="${escapeHtml(link)}">Open in FiberOps</a></p>` : ""}`,
    telegramHtml: [`<b>${items.length} monitoring alerts</b> (${escapeTelegram(summary)})`, ...lines.map(escapeTelegram), link && `<a href="${escapeTelegram(link)}">Open in FiberOps</a>`].filter(Boolean).join("\n"),
    whatsapp: { "1": "Several alerts", "2": `${items.length} monitoring alerts (${summary})`, "3": lines.slice(0, 5).join("; ") },
  };
}

/** True when `now` falls inside quiet hours ("22:00"–"07:00" may cross midnight). */
export function inQuietHours(quietStart: string | null, quietEnd: string | null, timeZone: string, now: Date) {
  if (!quietStart || !quietEnd || !/^\d{2}:\d{2}$/.test(quietStart) || !/^\d{2}:\d{2}$/.test(quietEnd) || quietStart === quietEnd) return false;
  let hhmm: string;
  try {
    hhmm = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  } catch {
    return false;
  }
  return quietStart < quietEnd ? hhmm >= quietStart && hhmm < quietEnd : hhmm >= quietStart || hhmm < quietEnd;
}
