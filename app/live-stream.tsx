"use client";

import { useEffect } from "react";

/**
 * One live connection per browser tab for every live feature (monitoring,
 * team chat). Server wake-ups are passed on as window "fo-live" events with
 * { kind }: "alarm" | "state" | "maintenance" | "chat" | "poll" | "visible".
 * If the stream drops, the browser keeps retrying and a "poll" event is sent
 * every 30 s meanwhile, so screens still catch up.
 */
export const FO_LIVE = "fo-live";
const FALLBACK_MS = 30_000;

export function onLive(handler: (kind: string) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<{ kind: string }>).detail?.kind ?? "poll");
  window.addEventListener(FO_LIVE, listener);
  return () => window.removeEventListener(FO_LIVE, listener);
}

export function LiveStream() {
  useEffect(() => {
    const emit = (kind: string) => window.dispatchEvent(new CustomEvent(FO_LIVE, { detail: { kind } }));
    let fallback: ReturnType<typeof setInterval> | null = null;
    const startFallback = () => { if (!fallback) fallback = setInterval(() => emit("poll"), FALLBACK_MS); };
    let source: EventSource | null = null;
    if (typeof EventSource !== "undefined") {
      source = new EventSource("/api/live/stream");
      source.addEventListener("live", (e) => {
        try { emit((JSON.parse((e as MessageEvent).data) as { k: string }).k); } catch { emit("poll"); }
      });
      source.onopen = () => { if (fallback) { clearInterval(fallback); fallback = null; } emit("poll"); };
      source.onerror = () => startFallback();
    } else {
      startFallback();
    }
    const onVisible = () => { if (document.visibilityState === "visible") emit("visible"); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { source?.close(); if (fallback) clearInterval(fallback); document.removeEventListener("visibilitychange", onVisible); };
  }, []);
  return null;
}
