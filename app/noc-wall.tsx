"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BellRing, Maximize2, Minimize2, MonitorPlay, NotebookPen, Volume2, VolumeX } from "lucide-react";

/**
 * NOC wall (docs/p11-modules.md §8): a full-screen board for the NOC room — alarm board, devices not
 * up, PON health, busiest ports, shift handover notes. Refreshes every 15 seconds; can beep when a new
 * critical alarm opens.
 */

type Wall = {
  at: string;
  deviceCounts: Record<string, number>;
  alarmCounts: { CRITICAL: number; MAJOR: number; MINOR: number; WARNING: number };
  onts: { online: number; offline: number; weak: number };
  alarms: Array<{ id: string; deviceId?: string; interfaceId?: string | null; severity: "CRITICAL" | "MAJOR" | "MINOR" | "WARNING"; state: string; title: string; openedAt: string; device: string; port: string | null; acknowledgedBy: string | null; children: number }>;
  notUp: Array<{ id: string; name: string; kind: string; state: string; since: string; error: string | null }>;
  pons: Array<{ olt: string; pon: string; online: number; offline: number; weak: number }>;
  busiest: Array<{ id: string; deviceId?: string; device: string; name: string; speedMbps: number; inBps: number; outBps: number; pct: number }>;
  notes: Array<{ id: string; body: string; at: string; by: string | null }>;
  organization?: string;
};

const REFRESH_MS = 15_000;
const SOUND_KEY = "fo-noc-wall-sound";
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
export function NocWall({ canNote, canManage = false, source = "/api/nms/wall", display = false, onOpenDevice }: {
  canNote: boolean; canManage?: boolean; source?: string; display?: boolean;
  /** In the app: alarms, devices and ports open the device in Network monitoring (docs/p12-noc.md N4). Not on a TV link. */
  onOpenDevice?: (deviceId: string, interfaceId?: string | null) => void;
}) {
  const open = (deviceId?: string, interfaceId?: string | null) => (onOpenDevice && deviceId && !display ? () => onOpenDevice(deviceId, interfaceId) : undefined);
  const clickable = (deviceId?: string) => (onOpenDevice && deviceId && !display ? "noc-click" : undefined);
  const [w, setW] = useState<Wall | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [sound, setSound] = useState(false);
  const [full, setFull] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const seenCritical = useRef<Set<string> | null>(null);

  useEffect(() => { try { setSound(localStorage.getItem(SOUND_KEY) === "on"); } catch { /* storage blocked */ } }, []);
  const load = useCallback(async () => {
    try {
      const res = await fetch(source, { credentials: display ? "omit" : "include", cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Unable to load.");
      setW(data as Wall); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, [source, display]);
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

  useEffect(() => {
    const onChange = () => setFull(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFull = () => { if (document.fullscreenElement) void document.exitFullscreen(); else void rootRef.current?.requestFullscreen().catch(() => {}); };
  const toggleSound = () => {
    const next = !sound; setSound(next);
    try { localStorage.setItem(SOUND_KEY, next ? "on" : "off"); } catch { /* storage blocked */ }
    if (next) beep(); // confirms the sound works (and unlocks audio in the browser)
  };
  const addNote = async (e: FormEvent) => {
    e.preventDefault(); if (!note.trim()) return; setSaving(true);
    try {
      const res = await fetch("/api/nms/handover", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: note.trim() }) });
      if (!res.ok) throw new Error((await res.json()).error ?? "Unable to save.");
      setNote(""); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setSaving(false); }
  };

  const down = (w?.deviceCounts.DOWN ?? 0);
  const total = w ? Object.values(w.deviceCounts).reduce((a, b) => a + b, 0) : 0;
  return <div ref={rootRef} className={`noc-wall${full ? " full" : ""}${display ? " display" : ""}`}>
    <header className="noc-wall-head">
      <div><span className="eyebrow">NOC WALL{w?.organization ? ` · ${w.organization.toUpperCase()}` : ""}</span><h1>{new Date(now).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} <small>{new Date(now).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}</small></h1></div>
      <div className="noc-wall-actions">
        {w && <small className="noc-wall-fresh">Updated {new Date(w.at).toLocaleTimeString("en-GB")}</small>}
        <button type="button" className="soft-button" onClick={toggleSound} aria-pressed={sound} title="Beep when a new critical alarm opens">{sound ? <Volume2 size={14} aria-hidden /> : <VolumeX size={14} aria-hidden />} Sound {sound ? "on" : "off"}</button>
        <button type="button" className="soft-button" onClick={toggleFull}>{full ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />} {full ? "Exit full screen" : "Full screen"}</button>
      </div>
    </header>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!w ? <p className="noc-wall-empty">Loading…</p> : <>
      <section className="noc-wall-tiles" aria-label="Summary">
        <div className={`noc-tile ${w.alarmCounts.CRITICAL ? "bad" : "ok"}`}><span>Critical</span><strong>{w.alarmCounts.CRITICAL}</strong></div>
        <div className={`noc-tile ${w.alarmCounts.MAJOR ? "warn" : "ok"}`}><span>Major</span><strong>{w.alarmCounts.MAJOR}</strong></div>
        <div className="noc-tile"><span>Minor · warning</span><strong>{w.alarmCounts.MINOR + w.alarmCounts.WARNING}</strong></div>
        <div className={`noc-tile ${down ? "bad" : "ok"}`}><span>Devices down</span><strong>{down}<small> / {total}</small></strong></div>
        <div className={`noc-tile ${w.onts.offline ? "warn" : "ok"}`}><span>ONTs offline</span><strong>{w.onts.offline}<small> / {w.onts.online + w.onts.offline}</small></strong></div>
        <div className={`noc-tile ${w.onts.weak ? "warn" : "ok"}`}><span>Weak light</span><strong>{w.onts.weak}</strong></div>
      </section>
      {/* Fixed NOC layout: alarm board large on the left; devices not up and handover on the right;
          PON health and busiest ports along the bottom. Rows share a height; long lists scroll inside. */}
      <div className="noc-wall-grid">
        <section className="noc-panel noc-a-alarms" aria-label="Alarm board">
          <h2><BellRing size={15} aria-hidden /> Alarms <span className={`noc-count ${w.alarms.length ? "bad" : "ok"}`}>{w.alarms.length}</span></h2>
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
          <h2>Devices not up <span className={`noc-count ${w.notUp.length ? "bad" : "ok"}`}>{w.notUp.length}</span></h2>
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
          <h2><NotebookPen size={15} aria-hidden /> Shift handover</h2>
          {canNote && <form onSubmit={(e) => void addNote(e)} className="noc-note-form"><input className="text-input" placeholder="Note for the next shift…" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} /><button type="submit" className="primary-button" disabled={saving || note.trim().length < 3}>Add</button></form>}
          <div className="noc-panel-body">
          {!w.notes.length ? <p className="noc-wall-empty">No notes yet.</p> : <ul>{w.notes.map((n) => <li key={n.id}><div><strong>{n.body}</strong><small>{n.by ?? "—"} · {new Date(n.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small></div></li>)}</ul>}
          </div>
        </section>
      </div>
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
