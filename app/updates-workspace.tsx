"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpCircle, CheckCircle2, Clock, LoaderCircle, Moon, RefreshCw, ShieldAlert, Sparkles, X } from "lucide-react";

/**
 * One-click updates (docs/p14-updates.md): the version installed, what is available with its
 * What's new, Update now / Tonight, the progress of a running update and past updates. Only the
 * administrators of the organization that runs the server see this (lib/updates.ts).
 */

type Note = { type: "feature" | "improvement" | "fix" | "security"; text: string };
type Release = { version: string; publishedAt: string; recommended: boolean; notes: Note[]; summary: string; directFrom: boolean; minFrom: string | null };
type Update = { id: string; version: string; fromVersion: string; status: string; step: string | null; error: string | null; log: Array<{ at?: string; text: string }>;
  runAt: string; requestedAt: string; startedAt: string | null; finishedAt: string | null; requestedBy: string | null };
export type UpdatesView = {
  current: string; available: Release[]; target: Release | null; tonight: string; timeZone: string;
  updater: { running: boolean; seenAt: string | null; checkedAt: string | null; checkError: string | null; checkRequested: boolean };
  active: Update | null; history: Update[];
};

const NOTE_LABEL: Record<Note["type"], string> = { feature: "New", improvement: "Improved", fix: "Fixed", security: "Security" };
const STATUS_LABEL: Record<string, string> = { SCHEDULED: "Scheduled", RUNNING: "Updating", DONE: "Updated", FAILED: "Failed, nothing changed", ROLLED_BACK: "Failed, put back as it was", CANCELLED: "Cancelled" };
const when = (iso: string, timeZone?: string) => new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Something went wrong.");
  return data as T;
}

export function ReleaseNotes({ notes }: { notes: Note[] }) {
  if (!notes.length) return <p className="nms-sub">No notes for this release.</p>;
  const order: Note["type"][] = ["security", "feature", "improvement", "fix"];
  return <ul className="update-notes">{[...notes].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)).map((n, i) =>
    <li key={i}><span className={`update-note-type ${n.type}`}>{NOTE_LABEL[n.type]}</span><span>{n.text}</span></li>)}</ul>;
}

export function UpdatesWorkspace() {
  const [v, setV] = useState<UpdatesView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // While an update runs the app restarts: requests fail for a minute or two. Say so, do not alarm.
  const [restarting, setRestarting] = useState(false);
  const wasRunning = useRef(false);

  const load = useCallback(async () => {
    try {
      const next = await api<UpdatesView>("/api/updates");
      setV(next); setRestarting(false); setError("");
      // Back after an update finished: the page itself is still the old version.
      if (wasRunning.current && !next.active) window.location.reload();
      wasRunning.current = next.active?.status === "RUNNING";
    } catch (e) {
      if (wasRunning.current) setRestarting(true);
      else setError(e instanceof Error ? e.message : "Unable to load updates.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // Follow a scheduled or running update, and a requested check.
  const following = !!v?.active || restarting || !!v?.updater.checkRequested;
  useEffect(() => {
    if (!following) return;
    const t = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(t);
  }, [following, load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await fn(); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); } finally { setBusy(false); }
  };
  const start = (version: string, at: "now" | "tonight") => {
    const text = at === "now"
      ? `Update FiberOps to ${version} now?\n\nA backup is taken first. The app, monitoring, alerts and billing stop for about 1 to 3 minutes while it installs. If anything goes wrong, it is put back as it was.`
      : `Update FiberOps to ${version} tonight at ${when(v!.tonight, v!.timeZone)}?\n\nA backup is taken first; if anything goes wrong it is put back as it was. You can cancel until it starts.`;
    if (window.confirm(text)) void act(() => api("/api/updates", { method: "POST", body: JSON.stringify({ version, when: at }) }));
  };

  if (!v) return <div className="bill-workspace">{error ? <div className="form-error" role="alert">{error}</div> : <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>}</div>;
  const { target, active, updater } = v;
  const others = v.available.filter((r) => r.version !== target?.version);
  return <div className="bill-workspace">
    <div className="workspace-title"><span className="eyebrow">ADMINISTRATION</span><h1>Updates</h1>
      <p className="bill-lead">You are running <strong>FiberOps {v.current}</strong>. New versions from ThinkNet appear here with what changed. Updating takes a backup first and puts everything back as it was if anything goes wrong.</p></div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!updater.running && <div className="bill-secret" role="status"><ShieldAlert size={16} aria-hidden />
      <div><strong>The updater is not running on this server</strong>
        <p>New versions cannot be found or installed until it is. Whoever runs the server installs it once with <code>sudo scripts/updater.sh --install</code> (setup guide, section 1b).{updater.seenAt ? ` Last seen ${when(updater.seenAt)}.` : ""}</p></div></div>}

    {restarting && <section className="panel ops-panel update-progress" role="status"><LoaderCircle size={16} className="spin" aria-hidden />
      <div><strong>FiberOps is restarting with the new version…</strong><p className="nms-sub">This page reconnects by itself. It usually takes 1 to 3 minutes.</p></div></section>}

    {active && !restarting && <section className="panel ops-panel update-progress" role="status">
      {active.status === "RUNNING" ? <LoaderCircle size={16} className="spin" aria-hidden /> : <Clock size={16} aria-hidden />}
      <div>
        <strong>{active.status === "RUNNING" ? `Updating to ${active.version}: ${active.step ?? "starting"}` : `Update to ${active.version} scheduled for ${when(active.runAt, v.timeZone)}`}</strong>
        <p className="nms-sub">Asked by {active.requestedBy ?? "an administrator"} on {when(active.requestedAt)}.{active.status === "RUNNING" ? " The app restarts during the update; this page follows it." : ""}</p>
        {active.log.length > 0 && <ol className="update-log">{active.log.map((l, i) => <li key={i}>{l.at ? <time>{new Date(l.at).toLocaleTimeString("en-GB")}</time> : null}{l.text}</li>)}</ol>}
      </div>
      {active.status === "SCHEDULED" && <button type="button" className="soft-button" disabled={busy} onClick={() => { if (window.confirm(`Cancel the update to ${active.version}?`)) void act(() => api(`/api/updates/${active.id}`, { method: "DELETE" })); }}><X size={13} aria-hidden /> Cancel</button>}
    </section>}

    {target ? <section className={`panel ops-panel update-card ${target.recommended ? "recommended" : ""}`}>
      <div className="bill-form-head"><div><span className="eyebrow">{target.recommended ? "RECOMMENDED UPDATE" : "UPDATE AVAILABLE"}</span>
        <h2>{target.recommended ? <ShieldAlert size={15} aria-hidden /> : <Sparkles size={15} aria-hidden />} FiberOps {target.version}</h2>
        <p className="nms-sub">Released {day(target.publishedAt)}{target.summary ? ` · ${target.summary}` : ""}{target.recommended ? " · includes security fixes" : ""}</p></div></div>
      <ReleaseNotes notes={target.notes} />
      {!active && <div className="bill-row">
        <button type="button" className="primary-button" disabled={busy || !updater.running} onClick={() => start(target.version, "now")}><ArrowUpCircle size={14} aria-hidden /> Update now</button>
        <button type="button" className="soft-button" disabled={busy || !updater.running} onClick={() => start(target.version, "tonight")}><Moon size={13} aria-hidden /> Tonight at {new Date(v.tonight).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: v.timeZone })}</button>
      </div>}
      {others.length > 0 && <details className="update-more"><summary>{others.length} other version{others.length === 1 ? "" : "s"} since yours</summary>
        {others.map((r) => <div key={r.version}><strong>{r.version}</strong> <small className="nms-sub">{day(r.publishedAt)}{!r.directFrom && r.minFrom ? ` · needs ${r.minFrom} first` : ""}</small><ReleaseNotes notes={r.notes} /></div>)}</details>}
    </section> : <section className="panel ops-panel update-card"><CheckCircle2 size={16} aria-hidden className="tone-good" /> <strong>FiberOps is up to date.</strong></section>}

    <section className="panel ops-panel">
      <div className="bill-form-head"><div><span className="eyebrow">CHECKING FOR UPDATES</span><h2>Release list</h2></div>
        <button type="button" className="soft-button" disabled={busy || !updater.running || updater.checkRequested} onClick={() => void act(() => api("/api/updates/check", { method: "POST" }))}>
          {updater.checkRequested ? <LoaderCircle size={13} className="spin" aria-hidden /> : <RefreshCw size={13} aria-hidden />} {updater.checkRequested ? "Checking…" : "Check now"}</button></div>
      <p className="nms-sub">The server checks ThinkNet&apos;s signed release list once a day{updater.checkedAt ? `; last checked ${when(updater.checkedAt)}` : ""}. Only versions signed by ThinkNet are offered.</p>
      {updater.checkError && <div className="form-error" role="alert">Last check failed: {updater.checkError}</div>}
    </section>

    {v.history.length > 0 && <section className="panel ops-panel">
      <div className="bill-form-head"><div><span className="eyebrow">HISTORY</span><h2>Past updates</h2></div></div>
      <ul className="bill-list">{v.history.map((u) => <li key={u.id}>
        <span className={`status-pill ${u.status === "DONE" ? "good" : u.status === "CANCELLED" ? "" : "bad"}`}>{STATUS_LABEL[u.status] ?? u.status}</span>{" "}
        <strong>{u.fromVersion} → {u.version}</strong>
        <small className="nms-sub">{when(u.finishedAt ?? u.requestedAt)}{u.requestedBy ? ` · ${u.requestedBy}` : ""}{u.error ? ` · ${u.error}` : ""}</small></li>)}</ul>
    </section>}
  </div>;
}

/**
 * Dashboard banner for the administrators who can update: a new version (dismissable per version,
 * except recommended ones), or an update scheduled or running.
 */
export function UpdateBanner({ onOpen }: { onOpen: () => void }) {
  const [v, setV] = useState<UpdatesView | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    setDismissed(window.localStorage.getItem("fiberops.update-dismissed"));
    const load = () => api<UpdatesView>("/api/updates").then(setV).catch(() => undefined);
    void load();
    const t = window.setInterval(load, 30 * 60_000);
    return () => window.clearInterval(t);
  }, []);
  if (!v) return null;
  if (v.active) {
    return <div className="update-banner" role="status"><Clock size={15} aria-hidden />
      <span>{v.active.status === "RUNNING" ? `FiberOps is updating to ${v.active.version}.` : `FiberOps will update to ${v.active.version} on ${when(v.active.runAt, v.timeZone)}.`}</span>
      <button type="button" className="text-action" onClick={onOpen}>Details</button></div>;
  }
  const t = v.target;
  if (!t || (!t.recommended && dismissed === t.version)) return null;
  return <div className={`update-banner ${t.recommended ? "recommended" : ""}`} role="status">
    {t.recommended ? <ShieldAlert size={15} aria-hidden /> : <Sparkles size={15} aria-hidden />}
    <span><strong>FiberOps {t.version} is available</strong>{t.summary ? `: ${t.summary}` : ""}{t.recommended ? ". Recommended: it includes security fixes." : "."}</span>
    <button type="button" className="primary-button small" onClick={onOpen}>What&apos;s new &amp; update</button>
    {!t.recommended && <button type="button" className="icon-button small" aria-label="Hide until the next version" title="Hide until the next version"
      onClick={() => { window.localStorage.setItem("fiberops.update-dismissed", t.version); setDismissed(t.version); }}><X size={13} /></button>}
  </div>;
}
