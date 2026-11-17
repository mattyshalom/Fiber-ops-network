"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Bell, BellOff, BellRing, CheckCircle2, X, XCircle } from "lucide-react";
import { onLive } from "@/app/live-stream";

/**
 * Announces alarms while the app is open in a browser tab, on every screen:
 * "core-1 is down", "sfp-sfpplus1 on core-1 is down", "core-1 is up again".
 *
 * - Follows the alarm event feed (/api/nms/events?after=cursor). The tab's
 *   live connection (app/live-stream.tsx) wakes it the moment the poller
 *   records something; if that connection drops it checks every 30 s.
 * - Every wake-up is also passed on as a window "nms-live" event, so open
 *   monitoring screens refresh at once.
 * - Announced: critical and major alarms (and degraded devices) when they open,
 *   reopen or stop being held back, and their recovery. Alarms held back by a
 *   maintenance window or an upstream failure are not announced.
 * - Toasts always; desktop notifications when the person turns them on (per
 *   browser; needs permission and https or localhost). Clicking opens the device.
 *   Telegram, e-mail and WhatsApp (N3) cover people not looking at the app.
 */

type Severity = "CRITICAL" | "MAJOR" | "MINOR" | "WARNING";
export type FeedEvent = {
  id: string; kind: string; at: string; note: string | null; actor: { displayName: string } | null;
  alarm: { id: string; type: string; severity: Severity; state: string; title: string; detail: string | null; openedAt: string; clearedAt: string | null; suppressedReason: string | null; deviceId: string; occurrences: number };
};
export type Notice = { key: string; deviceId: string; tone: "down" | "degraded" | "up"; title: string; body: string };

const PREF_KEY = "nms-desktop-alerts";
const PREF_EVENT = "nms-alerts-pref";
export const LIVE_EVENT = "nms-live";
const TOAST_MS = 12_000;

function readPref() {
  try { return localStorage.getItem(PREF_KEY) === "on"; } catch { return false; }
}
function writePref(on: boolean) {
  try { localStorage.setItem(PREF_KEY, on ? "on" : "off"); } catch { /* storage blocked: the setting lasts this page only */ }
  window.dispatchEvent(new Event(PREF_EVENT));
}
function notificationsSupported() {
  return typeof window !== "undefined" && "Notification" in window && window.isSecureContext;
}

function duration(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
}

const ANNOUNCE_OPEN = new Set(["OPENED", "REOPENED", "SURFACED"]);
const RECOVERY_TYPES = new Set(["DEVICE_DOWN", "DEVICE_DEGRADED", "INTERFACE_DOWN"]);
const isLoud = (a: FeedEvent["alarm"]) => a.severity === "CRITICAL" || a.severity === "MAJOR" || a.type === "DEVICE_DEGRADED";

/** Which feed events are worth telling someone about (pure; unit-tested). */
export function noticesFor(events: FeedEvent[]): Notice[] {
  const notices: Notice[] = [];
  for (const e of events) {
    const a = e.alarm;
    if (ANNOUNCE_OPEN.has(e.kind)) {
      // The alarm as it is now: skip it if it has since been held back or cleared.
      if (a.suppressedReason || a.state === "CLEARED" || !isLoud(a)) continue;
      const flapping = e.kind === "REOPENED" && a.occurrences >= 3 ? ` Flapping: ${a.occurrences} times recently.` : "";
      notices.push({ key: `${a.id}:${e.id}`, deviceId: a.deviceId, tone: a.type === "DEVICE_DEGRADED" ? "degraded" : "down", title: a.title, body: `${a.detail ?? (a.severity === "CRITICAL" ? "Critical alarm." : "Major alarm.")}${flapping}`.trim() });
    } else if (e.kind === "CLEARED" && !e.actor && RECOVERY_TYPES.has(a.type) && isLoud(a) && !a.suppressedReason) {
      const title = a.title.replace(/ is (down|degraded)$/, " is up again");
      const lasted = a.clearedAt ? ` for ${duration(new Date(a.clearedAt).getTime() - new Date(a.openedAt).getTime())}` : "";
      notices.push({ key: `${a.id}:${e.id}`, deviceId: a.deviceId, tone: "up", title, body: `${a.type === "DEVICE_DEGRADED" ? "Degraded" : "Down"}${lasted}.` });
    }
  }
  return notices;
}

export function NmsAlertWatcher({ onOpenDevice }: { onOpenDevice: (deviceId: string) => void }) {
  const [toasts, setToasts] = useState<Notice[]>([]);
  const cursor = useRef<string | null>(null);
  const busy = useRef(false);
  const again = useRef(false);
  const openRef = useRef(onOpenDevice);
  useEffect(() => { openRef.current = onOpenDevice; }, [onOpenDevice]);

  const dismiss = useCallback((key: string) => setToasts((list) => list.filter((t) => t.key !== key)), []);

  const announce = useCallback((notices: Notice[]) => {
    if (!notices.length) return;
    setToasts((list) => [...notices, ...list].slice(0, 5));
    for (const n of notices) setTimeout(() => dismiss(n.key), n.tone === "up" ? TOAST_MS : TOAST_MS * 3);
    if (!readPref() || !notificationsSupported() || Notification.permission !== "granted") return;
    // Many alarms at once (a site losing power) become one notification.
    const batch = notices.length > 3
      ? [{ title: `${notices.length} monitoring alerts`, body: summarize(notices), tag: "nms-batch", deviceId: null as string | null, sticky: notices.some((n) => n.tone === "down") }]
      : notices.map((n) => ({ title: n.title, body: n.body, tag: `nms-${n.deviceId}`, deviceId: n.deviceId as string | null, sticky: n.tone === "down" }));
    for (const notice of batch) {
      try {
        const shown = new Notification(notice.title, { body: notice.body, tag: notice.tag, requireInteraction: notice.sticky });
        shown.onclick = () => { window.focus(); if (notice.deviceId) openRef.current(notice.deviceId); shown.close(); };
      } catch { /* some browsers only allow notifications from a service worker; the toast is still shown */ }
    }
  }, [dismiss]);

  // Fetch everything after the cursor; overlapping wake-ups are merged into one more fetch.
  const check = useCallback(async () => {
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    try {
      do {
        again.current = false;
        const url = cursor.current ? `/api/nms/events?after=${cursor.current}` : "/api/nms/events";
        const response = await fetch(url, { credentials: "include" }).catch(() => null);
        if (!response?.ok) return;
        const data = await response.json() as { cursor: string; events: FeedEvent[] };
        const first = cursor.current === null;
        cursor.current = data.cursor;
        if (!first) announce(noticesFor(data.events));
        if (data.events.length >= 200) again.current = true;
      } while (again.current);
    } finally {
      busy.current = false;
    }
  }, [announce]);

  // Wake-ups come from the tab's shared live connection (app/live-stream.tsx).
  // Chat messages are not monitoring news; everything else refreshes the monitoring screens too.
  useEffect(() => {
    void check();
    return onLive((kind) => {
      if (kind === "chat") return;
      void check();
      window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: { kind } }));
    });
  }, [check]);

  if (!toasts.length) return null;
  return <div className="nms-toasts" aria-live="polite">
    {toasts.map((t) => {
      const Icon = t.tone === "down" ? XCircle : t.tone === "degraded" ? AlertTriangle : CheckCircle2;
      return <div key={t.key} className={`nms-toast nms-toast-${t.tone}`} role={t.tone === "down" ? "alert" : "status"}>
        <Icon size={16} aria-hidden />
        <button type="button" className="nms-toast-body" onClick={() => { openRef.current(t.deviceId); dismiss(t.key); }}>
          <strong>{t.title}</strong><span>{t.body}</span>
        </button>
        <button type="button" className="icon-button small" aria-label={`Dismiss: ${t.title}`} onClick={() => dismiss(t.key)}><X size={13} /></button>
      </div>;
    })}
  </div>;
}

function summarize(notices: Notice[]) {
  const count = (tone: Notice["tone"]) => notices.filter((n) => n.tone === tone).length;
  return [count("down") && `${count("down")} down`, count("degraded") && `${count("degraded")} degraded`, count("up") && `${count("up")} back up`].filter(Boolean).join(", ") + ".";
}

/** Turn desktop notifications on or off for this browser. */
export function DesktopAlertsToggle() {
  const [on, setOn] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  useEffect(() => {
    const sync = () => {
      setOn(readPref());
      setPermission(notificationsSupported() ? Notification.permission : "unsupported");
    };
    sync();
    window.addEventListener(PREF_EVENT, sync);
    return () => window.removeEventListener(PREF_EVENT, sync);
  }, []);

  if (permission === "unsupported") {
    return <button type="button" className="soft-button" disabled title="Desktop notifications need a secure (https) page in a browser that supports them."><BellOff size={14} /> Desktop alerts unavailable</button>;
  }
  if (permission === "denied") {
    return <button type="button" className="soft-button" disabled title="Notifications are blocked for this site. Allow them in the browser's site settings."><BellOff size={14} /> Alerts blocked by browser</button>;
  }
  const enable = async () => {
    const result = permission === "granted" ? "granted" : await Notification.requestPermission();
    setPermission(result);
    if (result !== "granted") return;
    writePref(true);
    try { new Notification("Desktop alerts are on", { body: "You will be told here about critical and major alarms and recoveries, while FiberOps is open.", tag: "nms-test" }); } catch { /* ignore */ }
  };
  return on && permission === "granted"
    ? <button type="button" className="soft-button nms-alerts-on" aria-pressed="true" onClick={() => writePref(false)} title="Click to stop desktop notifications in this browser."><BellRing size={14} /> Desktop alerts on</button>
    : <button type="button" className="soft-button" aria-pressed="false" onClick={() => void enable()}><Bell size={14} /> Turn on desktop alerts</button>;
}
