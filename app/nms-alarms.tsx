"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AlarmImpact } from "@/app/nms-fibre";
import { AlertOctagon, AlertTriangle, BellDot, Check, CheckCheck, ChevronDown, ChevronRight, Info, LoaderCircle, MessageSquarePlus, Wrench, X } from "lucide-react";

/** Alarms and maintenance windows for network monitoring (P7 N2, docs/p7-nms.md). */

export type Severity = "CRITICAL" | "MAJOR" | "MINOR" | "WARNING";
export type Alarm = {
  id: string; type: string; severity: Severity; state: "OPEN" | "ACKNOWLEDGED" | "CLEARED"; title: string; detail: string | null;
  openedAt: string; lastSeenAt: string; occurrences: number; acknowledgedAt: string | null; clearedAt: string | null;
  suppressedReason: string | null; parentAlarmId: string | null; deviceId: string; interfaceId: string | null;
  device: { id: string; name: string; kind: string }; interface: { id: string; name: string; alias: string | null } | null;
  acknowledgedBy: { id: string; displayName: string } | null; clearedBy: { id: string; displayName: string } | null;
  _count: { childAlarms: number };
};
export type ActiveAlarms = { counts: Record<Severity, number>; suppressed: number; unacknowledged: number; alarms: Alarm[] };
export type MaintenanceWindow = {
  id: string; deviceId: string | null; includeDownstream: boolean; siteAssetId: string | null; startsAt: string; endsAt: string; reason: string;
  status: "ACTIVE" | "UPCOMING" | "ENDED" | "CANCELLED"; device: { id: string; name: string } | null; siteAsset: { id: string; code: string; name: string } | null;
  createdBy: { displayName: string } | null;
};
type TimelineEvent = { id: string; kind: string; at: string; note: string | null; actor: { displayName: string } | null };
type Notified = { id: string; kind: string; level: number; channel: string; status: string; sentAt: string | null; createdAt: string; lastError: string | null; user: { displayName: string } | null; telegramChatId: string | null };
const CHANNEL_TEXT: Record<string, string> = { EMAIL: "e-mail", TELEGRAM: "Telegram", WHATSAPP: "WhatsApp" };
const NOTIFY_KIND: Record<string, string> = { OPENED: "Alert", ESCALATED: "Escalation", CLEARED: "Recovery" };
const NOTIFY_STATUS: Record<string, string> = { SENT: "sent", PENDING: "sending", FAILED: "failed", SKIPPED: "held", WAITING_CONFIGURATION: "channel not set up" };

export const SEVERITIES: Array<{ key: Severity; label: string; icon: typeof AlertOctagon }> = [
  { key: "CRITICAL", label: "Critical", icon: AlertOctagon },
  { key: "MAJOR", label: "Major", icon: AlertTriangle },
  { key: "MINOR", label: "Minor", icon: BellDot },
  { key: "WARNING", label: "Warning", icon: Info },
];
const SEVERITY_INFO = Object.fromEntries(SEVERITIES.map((s) => [s.key, s])) as Record<Severity, (typeof SEVERITIES)[number]>;
const HELD_BACK: Record<string, string> = { MAINTENANCE: "maintenance", UPSTREAM_DOWN: "upstream device down" };
const EVENT_TEXT: Record<string, string> = {
  OPENED: "Opened", REOPENED: "Came back", SURFACED: "No longer held back", SUPPRESSED: "Held back", ACKNOWLEDGED: "Acknowledged", NOTE: "Note", CLEARED: "Cleared",
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? "Request failed.");
  return data as T;
}

function ago(iso: string, now: number) {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min ago` : `${Math.floor(h / 24)} days ago`;
}
function lasted(from: string, to: string) {
  const m = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function SeverityPill({ severity, muted = false }: { severity: Severity; muted?: boolean }) {
  const info = SEVERITY_INFO[severity];
  const Icon = info.icon;
  return <span className={`nms-sev nms-sev-${severity.toLowerCase()} ${muted ? "muted" : ""}`}><Icon size={11} aria-hidden />{info.label}</span>;
}

/** Highest severity of announced alarms per device, for badges in the device list. */
export function alarmsByDevice(alarms: Alarm[]) {
  const map = new Map<string, { severity: Severity; count: number }>();
  const rank: Record<Severity, number> = { CRITICAL: 0, MAJOR: 1, MINOR: 2, WARNING: 3 };
  for (const a of alarms) {
    if (a.suppressedReason) continue;
    const current = map.get(a.deviceId);
    if (!current) map.set(a.deviceId, { severity: a.severity, count: 1 });
    else map.set(a.deviceId, { severity: rank[a.severity] < rank[current.severity] ? a.severity : current.severity, count: current.count + 1 });
  }
  return map;
}

export function AlarmsPanel({ active, now, canOperate, onChanged, onOpenDevice, deviceId, compact = false }: {
  active: ActiveAlarms | null; now: number; canOperate: boolean; onChanged: () => Promise<void>; onOpenDevice: (deviceId: string, interfaceId?: string | null) => void;
  /** Show only this device's alarms (device detail). */
  deviceId?: string;
  compact?: boolean;
}) {
  const [tab, setTab] = useState<"active" | "history">("active");
  const [showHeld, setShowHeld] = useState(false);
  const [history, setHistory] = useState<Alarm[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState("");

  const loadHistory = useCallback(async () => {
    const data = await api<{ alarms: Alarm[] }>(`/api/nms/alarms?view=history&days=7${deviceId ? `&deviceId=${deviceId}` : ""}`);
    setHistory(data.alarms);
  }, [deviceId]);
  useEffect(() => { if (tab === "history") loadHistory().catch((e) => setError(e instanceof Error ? e.message : "Unable to load history.")); }, [tab, loadHistory, active]);

  const all = useMemo(() => (active?.alarms ?? []).filter((a) => !deviceId || a.deviceId === deviceId), [active, deviceId]);
  const announced = all.filter((a) => !a.suppressedReason);
  const held = all.filter((a) => a.suppressedReason);
  const childrenOf = useMemo(() => {
    const map = new Map<string, Alarm[]>();
    for (const a of held) if (a.parentAlarmId) map.set(a.parentAlarmId, [...(map.get(a.parentAlarmId) ?? []), a]);
    return map;
  }, [held]);
  const rows = tab === "history" ? history ?? [] : showHeld ? [...announced, ...held.filter((a) => !a.parentAlarmId || !announced.some((p) => p.id === a.parentAlarmId))] : announced;

  if (compact && !all.length) return null;
  return <section className={`panel ops-panel nms-alarms ${compact ? "compact" : ""}`} aria-label="Alarms">
    <div className="ops-panel-heading">
      <div><span className="eyebrow">{compact ? "ON THIS DEVICE" : "ALARMS"}</span><h2>{compact ? `${announced.length} active alarm${announced.length === 1 ? "" : "s"}` : announced.length ? `${announced.length} active · ${active?.unacknowledged ?? 0} not acknowledged` : "No active alarms"}</h2></div>
      {!compact && <div className="nms-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "active"} className={`nms-chip ${tab === "active" ? "active" : ""}`} onClick={() => setTab("active")}>Active</button>
        <button type="button" role="tab" aria-selected={tab === "history"} className={`nms-chip ${tab === "history" ? "active" : ""}`} onClick={() => setTab("history")}>Last 7 days</button>
      </div>}
    </div>
    {!compact && tab === "active" && active && <div className="nms-sev-counts">
      {SEVERITIES.map((s) => <span key={s.key} className={`nms-sev-count ${active.counts[s.key] ? "" : "zero"}`}><SeverityPill severity={s.key} muted={!active.counts[s.key]} /> <strong>{active.counts[s.key]}</strong></span>)}
      {held.length > 0 && <button type="button" className="text-action ops-panel-link" aria-pressed={showHeld} onClick={() => setShowHeld((v) => !v)}>{showHeld ? "Hide" : "Show"} {held.length} held back</button>}
    </div>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {!active ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading alarms…</div>
      : tab === "history" && !history ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading history…</div>
      : !rows.length ? <div className="ops-empty">{tab === "history" ? "No alarms in the last 7 days." : held.length ? "Nothing needs attention; some alarms are held back (maintenance or an upstream device down)." : "All clear."}</div>
      : <ul className="nms-alarm-list">{rows.map((a) => <AlarmRow key={a.id} alarm={a} now={now} canOperate={canOperate} expanded={expanded === a.id}
          onToggle={() => setExpanded(expanded === a.id ? null : a.id)} onChanged={onChanged} onOpenDevice={onOpenDevice}
          filed={tab === "active" ? childrenOf.get(a.id) ?? [] : []} showDevice={!deviceId} />)}</ul>}
  </section>;
}

function AlarmRow({ alarm: a, now, canOperate, expanded, onToggle, onChanged, onOpenDevice, filed, showDevice }: {
  alarm: Alarm; now: number; canOperate: boolean; expanded: boolean; onToggle: () => void; onChanged: () => Promise<void>;
  onOpenDevice: (deviceId: string, interfaceId?: string | null) => void; filed: Alarm[]; showDevice: boolean;
}) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [noteFor, setNoteFor] = useState<"note" | "acknowledge" | "clear" | null>(null);
  const [note, setNote] = useState("");
  const [timeline, setTimeline] = useState<TimelineEvent[] | null>(null);
  const [notified, setNotified] = useState<Notified[]>([]);
  const cleared = a.state === "CLEARED";

  useEffect(() => {
    if (!expanded) return;
    api<{ events: TimelineEvent[]; notifications?: Notified[] }>(`/api/nms/alarms/${a.id}`).then((d) => { setTimeline(d.events); setNotified(d.notifications ?? []); }).catch((e) => setError(e instanceof Error ? e.message : "Unable to load the timeline."));
  }, [expanded, a.id, a.state, a.acknowledgedAt]);

  const run = async (action: "acknowledge" | "clear" | "note", text?: string) => {
    setBusy(action); setError("");
    try {
      await api(`/api/nms/alarms/${a.id}/actions`, { method: "POST", body: JSON.stringify({ action, ...(text ? { note: text } : {}) }) });
      setNoteFor(null); setNote("");
      await onChanged();
      if (expanded) setTimeline((await api<{ events: TimelineEvent[] }>(`/api/nms/alarms/${a.id}`)).events);
    } catch (e) { setError(e instanceof Error ? e.message : "Action failed."); } finally { setBusy(""); }
  };
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (noteFor) void run(noteFor, note.trim() || undefined); };

  return <li className={`nms-alarm nms-alarm-${a.severity.toLowerCase()} ${a.suppressedReason ? "held" : ""} ${cleared ? "cleared" : ""}`}>
    <div className="nms-alarm-main">
      <button type="button" className="nms-alarm-toggle" aria-expanded={expanded} onClick={onToggle} aria-label={`${expanded ? "Hide" : "Show"} the timeline of ${a.title}`}>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      <SeverityPill severity={a.severity} muted={!!a.suppressedReason || cleared} />
      <div className="nms-alarm-text">
        <strong>{a.title}</strong>
        <span>
          {a.detail && <>{a.detail} · </>}
          {showDevice && <><button type="button" className="text-action" onClick={() => onOpenDevice(a.deviceId, a.interfaceId)}>{a.device.name}{a.interface ? ` · ${a.interface.name}` : ""}</button> · </>}
          {cleared ? `cleared ${a.clearedAt ? ago(a.clearedAt, now) : ""}${a.clearedAt ? ` after ${lasted(a.openedAt, a.clearedAt)}` : ""}${a.clearedBy ? ` by ${a.clearedBy.displayName}` : ""}` : `since ${ago(a.openedAt, now)}`}
          {a.occurrences >= 3 && <span className="nms-flap"> · flapping ×{a.occurrences}</span>}
          {a.suppressedReason && <span className="nms-held"> · held back: {HELD_BACK[a.suppressedReason] ?? a.suppressedReason}</span>}
        </span>
        {a.state === "ACKNOWLEDGED" && <small className="nms-ack"><Check size={11} /> Acknowledged by {a.acknowledgedBy?.displayName ?? "someone"} {a.acknowledgedAt ? ago(a.acknowledgedAt, now) : ""}</small>}
        {filed.length > 0 && <small className="nms-filed">{filed.length} more alarm{filed.length === 1 ? "" : "s"} filed under this: {filed.slice(0, 4).map((f) => f.title).join(" · ")}{filed.length > 4 ? " …" : ""}</small>}
      </div>
      {canOperate && !cleared && <div className="nms-alarm-actions">
        {a.state === "OPEN" && <button type="button" className="soft-button" disabled={!!busy} onClick={() => void run("acknowledge")}>{busy === "acknowledge" ? <LoaderCircle size={13} className="spin" /> : <CheckCheck size={13} />} Acknowledge</button>}
        <button type="button" className="soft-button" disabled={!!busy} onClick={() => setNoteFor(noteFor === "note" ? null : "note")} aria-label={`Add a note to ${a.title}`}><MessageSquarePlus size={13} /> Note</button>
        <button type="button" className="soft-button" disabled={!!busy} onClick={() => setNoteFor(noteFor === "clear" ? null : "clear")}>Clear</button>
      </div>}
    </div>
    {noteFor && <form className="nms-alarm-note" onSubmit={submit}>
      <input className="text-input" autoFocus maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)}
        placeholder={noteFor === "clear" ? "Why is it being cleared? (optional — it reopens if the problem is still there)" : "Add a note for the team"} aria-label="Note" />
      <button type="submit" className="primary-button" disabled={!!busy || (noteFor === "note" && !note.trim())}>{busy ? <LoaderCircle size={13} className="spin" /> : null}{noteFor === "clear" ? "Clear alarm" : "Save note"}</button>
      <button type="button" className="icon-button small" aria-label="Cancel" onClick={() => { setNoteFor(null); setNote(""); }}><X size={13} /></button>
    </form>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {expanded && (a.type === "INTERFACE_DOWN" || a.type === "DEVICE_DOWN" || a.type === "PON_LOS" || a.type === "PON_POWER") && <AlarmImpact alarmId={a.id} canNote={canOperate} />}
    {expanded && <ol className="nms-timeline">
      {!timeline ? <li><LoaderCircle size={12} className="spin" /> Loading…</li>
        : timeline.map((e) => <li key={e.id}><time dateTime={e.at}>{new Date(e.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>
          <strong>{EVENT_TEXT[e.kind] ?? e.kind}</strong>{e.actor && <span> by {e.actor.displayName}</span>}{e.note && <span className="nms-timeline-note"> — {e.note}</span>}</li>)}
      {timeline && notified.length > 0 && <li className="nms-notified"><strong>Notified</strong>
        <ul>{notified.map((n) => <li key={n.id} className={`nms-notified-${n.status.toLowerCase()}`}>
          {NOTIFY_KIND[n.kind] ?? n.kind} by {CHANNEL_TEXT[n.channel] ?? n.channel} to {n.user?.displayName ?? (n.telegramChatId ? "Telegram group" : "—")}: {NOTIFY_STATUS[n.status] ?? n.status}
          {n.sentAt ? ` ${new Date(n.sentAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}{n.status !== "SENT" && n.lastError ? ` (${n.lastError})` : ""}
        </li>)}</ul></li>}
    </ol>}
  </li>;
}

// ---------------------------------------------------------------------------
// Maintenance windows
// ---------------------------------------------------------------------------

const DURATIONS = [30, 60, 120, 240, 480];

export function MaintenancePanel({ windows, devices, sites, canOperate, onChanged, onClose }: {
  windows: MaintenanceWindow[]; devices: Array<{ id: string; name: string }>; sites: Array<{ id: string; code: string; name: string; type: string }>;
  canOperate: boolean; onChanged: () => Promise<void>; onClose: () => void;
}) {
  const [target, setTarget] = useState<"device" | "site">("device");
  const [deviceId, setDeviceId] = useState(devices[0]?.id ?? "");
  const [includeDownstream, setIncludeDownstream] = useState(true);
  const [siteId, setSiteId] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [startLater, setStartLater] = useState(false);
  const [startsAt, setStartsAt] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const current = windows.filter((w) => w.status === "ACTIVE" || w.status === "UPCOMING");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy("create"); setError("");
    try {
      await api("/api/nms/maintenance", { method: "POST", body: JSON.stringify({
        ...(target === "device" ? { deviceId, includeDownstream } : { siteAssetId: siteId }),
        durationMinutes: minutes, reason, ...(startLater && startsAt ? { startsAt: new Date(startsAt).toISOString() } : {}),
      }) });
      setReason("");
      await onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to plan the window."); } finally { setBusy(""); }
  }
  async function end(w: MaintenanceWindow) {
    if (!window.confirm(w.status === "UPCOMING" ? `Cancel the planned window "${w.reason}"?` : `End "${w.reason}" now? Alarms that were held back will be announced.`)) return;
    setBusy(w.id); setError("");
    try { await api(`/api/nms/maintenance/${w.id}/end`, { method: "POST" }); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to end the window."); } finally { setBusy(""); }
  }

  return <section className="panel ops-panel nms-form nms-maintenance" aria-label="Maintenance windows">
    <div className="ops-panel-heading"><div><span className="eyebrow"><Wrench size={11} /> PLANNED WORK</span><h2>Maintenance windows</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <p className="nms-hint">During a window, alarms for the chosen equipment are recorded but not announced. When it ends, anything still wrong is announced.</p>
    {current.length > 0 ? <ul className="nms-window-list">{current.map((w) => <li key={w.id}>
      <span className={`nms-window-status ${w.status.toLowerCase()}`}>{w.status === "ACTIVE" ? "Active" : "Planned"}</span>
      <div><strong>{w.device ? `${w.device.name}${w.includeDownstream ? " and everything behind it" : ""}` : `Site ${w.siteAsset?.name ?? ""}`}</strong>
        <span>{w.reason} · {new Date(w.startsAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })} – {new Date(w.endsAt).toLocaleString([], { hour: "2-digit", minute: "2-digit" })}{w.createdBy ? ` · ${w.createdBy.displayName}` : ""}</span></div>
      {canOperate && <button type="button" className="soft-button" disabled={busy === w.id} onClick={() => void end(w)}>{w.status === "UPCOMING" ? "Cancel" : "End now"}</button>}
    </li>)}</ul> : <div className="ops-empty">No active or planned maintenance.</div>}
    {canOperate && <form onSubmit={submit} className="nms-window-form">
      <fieldset className="nms-fieldset">
        <legend className="field-label">Plan a window</legend>
        <div className="nms-media-filter" role="radiogroup" aria-label="Applies to">
          <button type="button" role="radio" aria-checked={target === "device"} className={`nms-chip ${target === "device" ? "active" : ""}`} onClick={() => setTarget("device")}>A device</button>
          <button type="button" role="radio" aria-checked={target === "site"} className={`nms-chip ${target === "site" ? "active" : ""}`} onClick={() => setTarget("site")}>A whole site</button>
        </div>
        <div className="nms-form-grid">
          {target === "device"
            ? <label><span className="field-label">Device</span><select className="select-input" value={deviceId} onChange={(e) => setDeviceId(e.target.value)} required>{devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
            : <label><span className="field-label">Site</span><select className="select-input" value={siteId} onChange={(e) => setSiteId(e.target.value)} required><option value="">Choose a site</option>{sites.filter((s) => s.type !== "CABLE").map((s) => <option key={s.id} value={s.id}>{s.type} · {s.name} ({s.code})</option>)}</select></label>}
          <label><span className="field-label">Duration</span><select className="select-input" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{DURATIONS.map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? "" : "s"}`}</option>)}</select></label>
          <label className="nms-form-wide"><span className="field-label">What is the work?</span><input className="text-input" required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. RouterOS upgrade, fibre splice at CL-0142" /></label>
        </div>
        {target === "device" && <label className="nms-check"><input type="checkbox" checked={includeDownstream} onChange={(e) => setIncludeDownstream(e.target.checked)} /> Include everything behind it (devices that have it as their upstream)</label>}
        <label className="nms-check"><input type="checkbox" checked={startLater} onChange={(e) => setStartLater(e.target.checked)} /> Start later</label>
        {startLater && <label><span className="field-label">Starts at</span><input className="text-input" type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} /></label>}
      </fieldset>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="nms-form-actions"><button type="submit" className="primary-button" disabled={busy === "create"}>{busy === "create" && <LoaderCircle size={14} className="spin" />} {startLater ? "Plan window" : "Start window now"}</button></div>
    </form>}
  </section>;
}
