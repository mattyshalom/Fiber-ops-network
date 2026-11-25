"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, BellRing, Megaphone, Check, Download, History, Maximize2, Minimize2, MonitorPlay, NotebookPen, RotateCcw, Star, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { LiveNumber } from "@/app/live-number";
import { LIVE_EVENT } from "@/app/nms-alert-watcher";
import { PingWatchPanel, type PingCard } from "@/app/nms-ping-watch";

/**
 * NOC wall (docs/p11-modules.md §8): a full-screen board for the NOC room — alarm board, devices not
 * up, PON health, busiest ports, shift handover notes. Refreshes every 15 seconds; can beep when a new
 * critical alarm opens.
 */

type Wall = {
  at: string;
  deviceCounts: Record<string, number>;
  alarmCounts: { CRITICAL: number; MAJOR: number; MINOR: number; WARNING: number };
  onts: { online: number; offline: number; weak: number; total?: number };
  devices?: { total: number; up: number };
  poller?: { lastPollAt: string | null; stale: boolean };
  resolvedToday?: number;
  pingWatch?: PingCard[];
  events?: Array<{ id: string; kind: string; at: string; by: string | null; title: string; severity: string; deviceId: string; interfaceId: string | null }>;
  alarms: Array<{ id: string; deviceId?: string; interfaceId?: string | null; severity: "CRITICAL" | "MAJOR" | "MINOR" | "WARNING"; state: string; title: string; openedAt: string; device: string; port: string | null; acknowledgedBy: string | null; children: number }>;
  notUp: Array<{ id: string; name: string; kind: string; state: string; since: string; error: string | null }>;
  pons: Array<{ olt: string; pon: string; online: number; offline: number; weak: number }>;
  busiest: Array<{ id: string; deviceId?: string; device: string; name: string; speedMbps: number; inBps: number; outBps: number; pct: number }>;
  notes: Array<Note>;
  organization?: string;
};

type Note = { id: string; body: string; at: string; by: string | null; important?: boolean; authorId?: string | null; resolvedAt?: string | null; resolvedBy?: string | null };
const EVENT_LABEL: Record<string, string> = { OPENED: "opened", REOPENED: "reopened", ACKNOWLEDGED: "acknowledged", CLEARED: "cleared", NOTE: "note" };
const REFRESH_MS = 15_000;
const SOUND_KEY = "fo-noc-wall-sound";
const VOICE_KEY = "fo-noc-wall-voice";

/** Say it out loud (the browser's own speech); alerts first, recoveries after. */
function speak(lines: string[]) {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    for (const text of lines.slice(0, 6)) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "en-GB"; u.rate = 0.95; u.pitch = 1;
      synth.speak(u);
    }
    if (lines.length > 6) synth.speak(new SpeechSynthesisUtterance(`And ${lines.length - 6} more changes.`));
  } catch { /* no speech available */ }
}
const age = (iso: string, now: number) => {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
};
const mbps = (bps: number) => (bps >= 1e9 ? `${(bps / 1e9).toFixed(2)} Gb/s` : `${(bps / 1e6).toFixed(bps >= 1e8 ? 0 : 1)} Mb/s`);

function beep() {
  try {
    const ctx = new AudioContext();
    [0, 0.35].forEach((t) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.type = "square"; osc.frequency.value = 880; gain.gain.value = 0.08;
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(ctx.currentTime + t); osc.stop(ctx.currentTime + t + 0.2);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch { /* no audio available */ }
}

/** `source`: where the wall's data comes from (a wall TV link uses /api/wall-display/:token). */
export function NocWall({ canNote, canManage = false, source = "/api/nms/wall", display = false, onOpenDevice, meId = null }: {
  canNote: boolean; canManage?: boolean; source?: string; display?: boolean;
  /** Who is looking (in the app): authors may delete their own note within an hour. */
  meId?: string | null;
  /** In the app: alarms, devices and ports open the device in Network monitoring (docs/p12-noc.md N4). Not on a TV link. */
  onOpenDevice?: (deviceId: string, interfaceId?: string | null) => void;
}) {
  const open = (deviceId?: string, interfaceId?: string | null) => (onOpenDevice && deviceId && !display ? () => onOpenDevice(deviceId, interfaceId) : undefined);
  const clickable = (deviceId?: string) => (onOpenDevice && deviceId && !display ? "noc-click" : undefined);
  const [w, setW] = useState<Wall | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [sound, setSound] = useState(false);
  const [voice, setVoice] = useState(false);
  // Last known state of devices and ping-watch addresses, to announce what changed (not on the first load).
  const known = useRef<Map<string, { name: string; down: boolean }> | null>(null);
  const [full, setFull] = useState(false);
  const [note, setNote] = useState("");
  const [important, setImportant] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const seenCritical = useRef<Set<string> | null>(null);

  useEffect(() => { try { setSound(localStorage.getItem(SOUND_KEY) === "on"); setVoice(localStorage.getItem(VOICE_KEY) === "on"); } catch { /* storage blocked */ } }, []);
  const load = useCallback(async () => {
    try {
      const res = await fetch(source, { credentials: display ? "omit" : "include", cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Unable to load.");
      setW(data as Wall); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, [source, display]);
  useEffect(() => {
    if (display) return; // TV links have no session for the live stream; they refresh on the timer
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onLive = () => { if (!timer) timer = setTimeout(() => { timer = null; void load(); }, 1000); };
    window.addEventListener(LIVE_EVENT, onLive);
    return () => { window.removeEventListener(LIVE_EVENT, onLive); if (timer) clearTimeout(timer); };
  }, [load, display]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    const c = setInterval(() => setNow(Date.now()), 30_000);
    return () => { clearInterval(t); clearInterval(c); };
  }, [load]);

  // Beep once for each critical alarm that was not on the board before (not on the first load).
  useEffect(() => {
    if (!w) return;
    const ids = new Set(w.alarms.filter((a) => a.severity === "CRITICAL").map((a) => a.id));
    if (seenCritical.current && sound && [...ids].some((id) => !seenCritical.current!.has(id))) beep();
    seenCritical.current = ids;
  }, [w, sound]);

  // Voice: "Alert: core-1 is down." / "core-1 is back up." for devices and ping-watch addresses.
  useEffect(() => {
    if (!w) return;
    const current = new Map<string, { name: string; down: boolean }>();
    const notUp = new Set(w.notUp.map((d) => d.id));
    for (const d of w.notUp) current.set(`d:${d.id}`, { name: d.name, down: d.state === "DOWN" });
    // Devices that are fine are not listed: carry their names forward so a recovery can be announced.
    for (const [key, v] of known.current ?? []) if (key.startsWith("d:") && !notUp.has(key.slice(2))) current.set(key, { name: v.name, down: false });
    for (const t of w.pingWatch ?? []) if (t.state !== "UNKNOWN") current.set(`p:${t.id}`, { name: t.name, down: t.state === "DOWN" });
    const before = known.current;
    known.current = current;
    if (!before || !voice) return;
    const downs: string[] = []; const ups: string[] = [];
    for (const [key, v] of current) {
      const was = before.get(key);
      if (v.down && (!was || !was.down)) downs.push(`Alert: ${v.name} is down.`);
      if (!v.down && was?.down) ups.push(`${v.name} is back up.`);
    }
    if (downs.length || ups.length) speak([...downs, ...ups]);
  }, [w, voice]);

  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFull = () => { if (document.fullscreenElement) void document.exitFullscreen(); else void rootRef.current?.requestFullscreen().catch(() => {}); };
  const toggleVoice = () => {
    const next = !voice; setVoice(next);
    try { localStorage.setItem(VOICE_KEY, next ? "on" : "off"); } catch { /* storage blocked */ }
    if (next) speak(["Voice alerts are on."]); // confirms it works (and unlocks speech in the browser)
    else { try { window.speechSynthesis?.cancel(); } catch { /* none */ } }
  };
  const toggleSound = () => {
    const next = !sound; setSound(next);
    try { localStorage.setItem(SOUND_KEY, next ? "on" : "off"); } catch { /* storage blocked */ }
    if (next) beep(); // confirms the sound works (and unlocks audio in the browser)
  };
  const addNote = async (e: FormEvent) => {
    e.preventDefault(); if (!note.trim()) return; setSaving(true);
    try {
      const res = await fetch("/api/nms/handover", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: note.trim(), important }) });
      if (!res.ok) throw new Error((await res.json()).error ?? "Unable to save.");
      setNote(""); setImportant(false); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setSaving(false); }
  };

  const noteAction = async (id: string, init: RequestInit, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    try {
      const res = await fetch(`/api/nms/handover/${id}`, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
      if (!res.ok) throw new Error((await res.json()).error ?? "Unable to save.");
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); }
  };
  const canDelete = (n: Note) => canManage || (!!meId && n.authorId === meId && Date.now() - new Date(n.at).getTime() <= 60 * 60_000);
  const down = (w?.deviceCounts.DOWN ?? 0);
  const total = w ? Object.values(w.deviceCounts).reduce((a, b) => a + b, 0) : 0;
  return <div ref={rootRef} className={`noc-wall${full ? " full" : ""}${display ? " display" : ""}`}>
    <header className="noc-wall-head">
      <div><span className="eyebrow">NOC WALL{w?.organization ? ` · ${w.organization.toUpperCase()}` : ""}</span><h1>{new Date(now).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} <small>{new Date(now).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</small></h1></div>
      <div className="noc-wall-actions">
        {w && <small className="noc-wall-fresh">Updated {new Date(w.at).toLocaleTimeString("en-GB")}</small>}
        <button type="button" className="soft-button" onClick={toggleSound} aria-pressed={sound} title="Beep when a new critical alarm opens">{sound ? <Volume2 size={14} aria-hidden /> : <VolumeX size={14} aria-hidden />} Sound {sound ? "on" : "off"}</button>
        <button type="button" className="soft-button" onClick={toggleVoice} aria-pressed={voice} title="Say out loud when a device or watched address goes down or comes back up"><Megaphone size={14} aria-hidden /> Voice {voice ? "on" : "off"}</button>
        <button type="button" className="soft-button" onClick={toggleFull}>{full ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />} {full ? "Exit full screen" : "Full screen"}</button>
      </div>
    </header>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!w ? <p className="noc-wall-empty">Loading…</p> : <>
      {w.poller?.stale && <div className="noc-stale" role="alert"><AlertTriangle size={16} aria-hidden /> Monitoring is not updating: no device has been polled {w.poller.lastPollAt ? `since ${new Date(w.poller.lastPollAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "yet"}. The figures below are the last known — check that the poller is running.</div>}
      <section className="noc-wall-tiles" aria-label="Summary">
        <div className={`noc-tile ${w.alarmCounts.CRITICAL ? "bad" : "ok"}`}><span>Critical alarms</span><strong><LiveNumber value={w.alarmCounts.CRITICAL} upIsGood={false} /></strong></div>
        <div className={`noc-tile ${w.alarmCounts.MAJOR ? "warn" : "ok"}`}><span>Major alarms</span><strong><LiveNumber value={w.alarmCounts.MAJOR} upIsGood={false} /></strong>
          <small className="noc-tile-sub">+ <LiveNumber value={w.alarmCounts.MINOR + w.alarmCounts.WARNING} upIsGood={false} /> minor / warning</small></div>
        <div className={`noc-tile ${down ? "bad" : "ok"}`}><span>Devices up</span><strong><LiveNumber value={w.devices?.up ?? total - down} /><small> / <LiveNumber value={w.devices?.total ?? total} neutral /></small></strong>
          <small className="noc-tile-sub">{down ? <><LiveNumber value={down} upIsGood={false} /> down</> : "all answering"}</small></div>
        <div className={`noc-tile ${w.onts.offline ? "warn" : "ok"}`}><span>ONTs online</span><strong><LiveNumber value={w.onts.online} /><small> / <LiveNumber value={w.onts.total ?? w.onts.online + w.onts.offline} neutral /></small></strong>
          <small className="noc-tile-sub">{(w.onts.total ?? w.onts.online + w.onts.offline) ? `${Math.round((w.onts.online / (w.onts.total ?? (w.onts.online + w.onts.offline))) * 1000) / 10} % online` : "no ONTs read yet"}</small></div>
        <div className={`noc-tile ${w.onts.offline ? "warn" : "ok"}`}><span>ONTs offline</span><strong><LiveNumber value={w.onts.offline} upIsGood={false} /></strong></div>
        <div className={`noc-tile ${w.onts.weak ? "warn" : "ok"}`}><span>Weak light</span><strong><LiveNumber value={w.onts.weak} upIsGood={false} /></strong><small className="noc-tile-sub">at or below −27 dBm</small></div>
      </section>
      {!!w.events?.length && <section className="noc-events" aria-label="Latest events">
        <span className="noc-events-label">Latest</span>
        <ul>{w.events.map((e) => <li key={e.id} className={`${e.kind === "CLEARED" ? "ok" : `sev-${e.severity.toLowerCase()}`} ${clickable(e.deviceId) ?? ""}`} onClick={open(e.deviceId, e.interfaceId)}>
          <time>{new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</time> {e.title} <em>{EVENT_LABEL[e.kind] ?? e.kind.toLowerCase()}{e.by ? ` by ${e.by}` : ""}</em></li>)}</ul>
      </section>}
      <PingWatchPanel targets={w.pingWatch ?? []} now={now} canManage={canNote} display={display} onChanged={load} />
      {/* Fixed NOC layout: alarm board large on the left; devices not up and handover on the right;
          PON health and busiest ports along the bottom. Rows share a height; long lists scroll inside. */}
      <div className="noc-wall-grid">
        <section className="noc-panel noc-a-alarms" aria-label="Alarm board">
          <h2><BellRing size={15} aria-hidden /> Alarms <span className={`noc-count ${w.alarms.length ? "bad" : "ok"}`}><LiveNumber value={w.alarms.length} upIsGood={false} /></span></h2>
          <div className="noc-panel-body">
          {!w.alarms.length ? <p className="noc-wall-empty ok">No active alarms.</p> : <ul>
            {w.alarms.map((a) => <li key={a.id} className={`sev-${a.severity.toLowerCase()} ${clickable(a.deviceId) ?? ""}`} onClick={open(a.deviceId, a.interfaceId)}>
              <span className="noc-sev">{a.severity}</span>
              <div><strong>{a.title}</strong><small>{a.device}{a.port ? ` · ${a.port}` : ""}{a.children ? ` · ${a.children} more behind it` : ""}{a.acknowledgedBy ? ` · ack ${a.acknowledgedBy}` : a.state === "OPEN" ? " · not acknowledged" : ""}</small></div>
              <span className="noc-age">{age(a.openedAt, now)}</span>
            </li>)}
          </ul>}
          </div>
        </section>
        <section className="noc-panel noc-a-notup" aria-label="Devices not up">
          <h2>Devices not up <span className={`noc-count ${w.notUp.length ? "bad" : "ok"}`}><LiveNumber value={w.notUp.length} upIsGood={false} /></span></h2>
          <div className="noc-panel-body">
          {!w.notUp.length ? <p className="noc-wall-empty ok">All {total} devices are up.</p> : <ul>
            {w.notUp.map((d) => <li key={d.id} className={`${d.state === "DOWN" ? "sev-critical" : "sev-minor"} ${clickable(d.id) ?? ""}`} onClick={open(d.id)}>
              <span className="noc-sev">{d.state}</span><div><strong>{d.name}</strong><small>{d.kind}{d.error ? ` · ${d.error}` : ""}</small></div><span className="noc-age">{age(d.since, now)}</span>
            </li>)}
          </ul>}
          </div>
        </section>
        <section className="noc-panel noc-a-pon" aria-label="PON health">
          <h2>PON health <span className={`noc-count ${w.onts.offline ? "warn" : "ok"}`}>{w.pons.length} port{w.pons.length === 1 ? "" : "s"}</span></h2>
          <div className="noc-panel-body">
          {!w.pons.length ? <p className="noc-wall-empty">No ONTs read yet.</p> : <table className="noc-table"><thead><tr><th>OLT · PON</th><th className="num">Online</th><th className="num">Offline</th><th className="num">Weak</th></tr></thead>
            <tbody>{w.pons.map((p) => <tr key={`${p.olt}-${p.pon}`} className={p.offline ? "bad" : p.weak ? "warn" : ""}><td>{p.olt} · {p.pon}</td><td className="num">{p.online}</td><td className="num">{p.offline}</td><td className="num">{p.weak}</td></tr>)}</tbody></table>}
          </div>
        </section>
        <section className="noc-panel noc-a-busy" aria-label="Busiest ports">
          <h2>Busiest ports now</h2>
          <div className="noc-panel-body">
          {!w.busiest.length ? <p className="noc-wall-empty">No monitored ports with traffic yet.</p> : <ul className="noc-bars">
            {w.busiest.map((p) => <li key={p.id} className={clickable(p.deviceId)} onClick={open(p.deviceId, p.id)}><div><strong>{p.device} · {p.name}</strong><small>↓ {mbps(p.inBps)} · ↑ {mbps(p.outBps)} of {p.speedMbps >= 1000 ? `${p.speedMbps / 1000} G` : `${p.speedMbps} M`}</small></div>
              <span className="noc-bar" aria-hidden><span style={{ width: `${Math.min(100, p.pct)}%` }} className={p.pct >= 80 ? "bad" : p.pct >= 60 ? "warn" : ""} /></span><span className="noc-age">{p.pct}%</span></li>)}
          </ul>}
          </div>
        </section>
        <section className="noc-panel noc-notes noc-a-notes" aria-label="Shift handover">
          <h2><NotebookPen size={15} aria-hidden /> Shift handover <span className={`noc-count ${w.notes.length ? "warn" : "ok"}`}><LiveNumber value={w.notes.length} neutral /></span></h2>
          {canNote && !display && <form onSubmit={(e) => void addNote(e)} className="noc-note-form">
            <input className="text-input" placeholder="Note for the next shift…" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
            <button type="button" className={`icon-button small noc-star ${important ? "on" : ""}`} aria-pressed={important} title="Important: pinned at the top in red" onClick={() => setImportant((v) => !v)}><Star size={13} aria-hidden /></button>
            <button type="submit" className="primary-button" disabled={saving || note.trim().length < 3}>Add</button></form>}
          <div className="noc-panel-body">
          {!w.notes.length ? <p className="noc-wall-empty ok">No open handover items.</p> : <ul>{w.notes.map((n) => <li key={n.id} className={n.important ? "noc-note-important" : ""}>
            <div><strong>{n.important && <Star size={11} aria-label="Important" className="noc-star-icon" />}{n.body}</strong><small>{n.by ?? "—"} · {new Date(n.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small></div>
            {canNote && !display && <span className="noc-note-actions">
              <button type="button" className="icon-button small" title="Done: taken care of (kept in the day's history)" aria-label="Mark done" onClick={() => void noteAction(n.id, { method: "PATCH", body: JSON.stringify({ resolved: true }) })}><Check size={13} /></button>
              <button type="button" className={`icon-button small noc-star ${n.important ? "on" : ""}`} title={n.important ? "No longer important" : "Mark important"} aria-label="Toggle important" onClick={() => void noteAction(n.id, { method: "PATCH", body: JSON.stringify({ important: !n.important }) })}><Star size={13} /></button>
              {canDelete(n) && <button type="button" className="icon-button small" title="Delete (written by mistake)" aria-label="Delete note" onClick={() => void noteAction(n.id, { method: "DELETE" }, "Delete this note? Use Done instead if the issue was taken care of: done notes stay in the day's history.")}><Trash2 size={13} /></button>}
            </span>}
          </li>)}</ul>}
          </div>
          <p className="noc-notes-foot">{w.resolvedToday ? <><LiveNumber value={w.resolvedToday} /> done today</> : "None done today yet"}{!display && <> · <button type="button" className="text-action" onClick={() => setHistoryOpen(true)}><History size={12} aria-hidden /> History</button></>}</p>
        </section>
      </div>
      {historyOpen && <HandoverHistory canNote={canNote} onClose={() => setHistoryOpen(false)} onChanged={load} />}
      {canManage && !display && !full && <details className="noc-manage"><summary>Manage wall displays (TV links)</summary><WallDisplays /></details>}
    </>}
  </div>;
}

type Display = { id: string; name: string; createdAt: string; lastSeenAt: string | null; createdBy: string | null };

/** Links for wall TVs (administrators): open once on the TV; no sign-in; withdraw any time. */
function WallDisplays() {
  const [rows, setRows] = useState<Display[]>([]);
  const [name, setName] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState("");
  const call = async <T,>(url: string, init?: RequestInit) => {
    const res = await fetch(url, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as { error?: string }).error ?? "Something went wrong.");
    return data as T;
  };
  const load = useCallback(() => call<Display[]>("/api/nms/wall/displays").then(setRows).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")), []);
  useEffect(() => { void load(); }, [load]);
  const add = async (e: FormEvent) => {
    e.preventDefault(); setError("");
    try { const r = await call<{ path: string }>("/api/nms/wall/displays", { method: "POST", body: JSON.stringify({ name: name.trim() }) }); setLink(`${window.location.origin}${r.path}`); setName(""); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to create."); }
  };
  const revoke = async (d: Display) => {
    if (!window.confirm(`Withdraw the link for "${d.name}"? That TV stops showing the wall.`)) return;
    try { await call(`/api/nms/wall/displays/${d.id}`, { method: "DELETE" }); await load(); } catch (err) { setError(err instanceof Error ? err.message : "Unable to withdraw."); }
  };
  return <section className="noc-panel noc-displays" aria-label="Wall displays">
    <h2><MonitorPlay size={15} aria-hidden /> Wall displays</h2>
    <p className="noc-wall-empty">A link for a TV in the NOC room: it shows this wall only, without signing in. Keep it private; withdraw it if it leaks.</p>
    {link && <div className="bill-secret" role="status"><div><strong>Open this on the TV — shown only now</strong><p><code>{link}</code></p>
      <button type="button" className="text-action" onClick={() => void navigator.clipboard?.writeText(link)}>Copy</button> <button type="button" className="text-action" onClick={() => setLink(null)}>Done</button></div></div>}
    <form className="noc-note-form" onSubmit={(e) => void add(e)}><input className="text-input" placeholder="Display name, e.g. NOC room TV" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /><button type="submit" className="primary-button" disabled={name.trim().length < 2}>Create link</button></form>
    {error && <div className="form-error" role="alert">{error}</div>}
    {rows.length > 0 && <ul>{rows.map((d) => <li key={d.id}><div><strong>{d.name}</strong><small>{d.lastSeenAt ? `last seen ${new Date(d.lastSeenAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "not opened yet"}{d.createdBy ? ` · by ${d.createdBy}` : ""}</small></div><span /><button type="button" className="text-action danger-action" onClick={() => void revoke(d)}>Withdraw</button></li>)}</ul>}
  </section>;
}

type DayNotes = { day: string; today: string; notes: Note[] };

/** Every day's handover notes, kept: pick a day, see what was noted and what became of it, export it. */
function HandoverHistory({ canNote, onClose, onChanged }: { canNote: boolean; onClose: () => void; onChanged: () => Promise<void> }) {
  const [day, setDay] = useState("");
  const [d, setD] = useState<DayNotes | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/nms/handover?day=${day || "today"}`, { credentials: "include", cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Unable to load.");
      setD(data as DayNotes); setError("");
      if (!day) setDay((data as DayNotes).day);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, [day]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [onClose]);
  const reopen = async (id: string) => {
    const res = await fetch(`/api/nms/handover/${id}`, { method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resolved: false }) });
    if (!res.ok) { setError((await res.json()).error ?? "Unable to reopen."); return; }
    await Promise.all([load(), onChanged()]);
  };
  const shift = (days: number) => { if (!d) return; const t = new Date(`${d.day}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + days); const next = t.toISOString().slice(0, 10); if (next <= d.today) setDay(next); };
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return <div className="nms-chart-modal" role="dialog" aria-modal="true" aria-label="Shift handover history" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="nms-chart-modal-box noc-history">
      <div className="nms-chart-modal-bar">
        <h2><History size={16} aria-hidden /> Shift handover history</h2>
        <div className="noc-history-nav">
          <button type="button" className="soft-button" onClick={() => shift(-1)}>‹ Previous day</button>
          <input className="text-input" type="date" value={day} max={d?.today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Day" />
          <button type="button" className="soft-button" onClick={() => shift(1)} disabled={!d || d.day >= d.today}>Next day ›</button>
          {d && <a className="soft-button" href={`/api/nms/handover/export?day=${d.day}`}><Download size={13} aria-hidden /> CSV</a>}
          <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
        </div>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!d ? <p className="noc-wall-empty">Loading…</p> : !d.notes.length ? <p className="noc-wall-empty">No notes were written on {new Date(`${d.day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}.</p>
        : <table className="data-table compact"><thead><tr><th>Written</th><th>Note</th><th>By</th><th>Status</th><th /></tr></thead>
          <tbody>{d.notes.map((n) => <tr key={n.id} className={n.resolvedAt ? "noc-done" : ""}>
            <td>{time(n.at)}</td>
            <td>{n.important && <Star size={11} aria-label="Important" className="noc-star-icon" />}{n.body}</td>
            <td>{n.by ?? "—"}</td>
            <td>{n.resolvedAt ? <span className="tone-ok-ink">Done {new Date(n.resolvedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{n.resolvedBy ? ` by ${n.resolvedBy}` : ""}</span> : <span className="tone-warn-ink">Open</span>}</td>
            <td>{canNote && n.resolvedAt && <button type="button" className="text-action" onClick={() => void reopen(n.id)}><RotateCcw size={11} aria-hidden /> Reopen</button>}</td>
          </tr>)}</tbody></table>}
      <p className="noc-wall-empty">Every note is kept. Done notes leave the wall but stay here with who closed them and when.</p>
    </div>
  </div>;
}
