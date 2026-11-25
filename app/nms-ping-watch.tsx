"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Antenna, Building2, Cable, Cctv, Database, Globe, House, LoaderCircle, Monitor, Network, Pause, Pencil, Phone, Play, PlugZap, Plus,
  RadioTower, Router, Server, ShieldCheck, Trash2, Wifi, X, type LucideIcon, Activity, Download, FileText,
} from "lucide-react";
import { LiveNumber } from "@/app/live-number";

/**
 * Ping watch on the NOC wall (docs/p12-noc.md §12): IP addresses (customers' and special services /
 * devices) shown green when they answer and red when they do not, with an icon for what each is.
 */

export const PING_ICONS: Array<{ key: string; label: string; Icon: LucideIcon }> = [
  { key: "home", label: "Home / residential customer", Icon: House },
  { key: "building", label: "Business / office", Icon: Building2 },
  { key: "server", label: "Server", Icon: Server },
  { key: "router", label: "Router / CPE", Icon: Router },
  { key: "switch", label: "Switch", Icon: Network },
  { key: "olt", label: "OLT / fibre", Icon: Cable },
  { key: "wifi", label: "Wi-Fi access point", Icon: Wifi },
  { key: "tower", label: "Tower / base station", Icon: RadioTower },
  { key: "link", label: "Radio link (PtP)", Icon: Antenna },
  { key: "camera", label: "CCTV camera", Icon: Cctv },
  { key: "phone", label: "VoIP / phone", Icon: Phone },
  { key: "firewall", label: "Firewall", Icon: ShieldCheck },
  { key: "globe", label: "Upstream / internet", Icon: Globe },
  { key: "power", label: "Power / UPS", Icon: PlugZap },
  { key: "database", label: "Database / storage", Icon: Database },
  { key: "monitor", label: "Display / PC", Icon: Monitor },
];
const ICON = Object.fromEntries(PING_ICONS.map((i) => [i.key, i.Icon])) as Record<string, LucideIcon>;

export type PingCard = { id: string; name: string; address: string; icon: string; group: string | null; state: string; since: string; rttMs: number | null; lossPct: number | null; checkedAt: string | null; customer: string | null;
  /** Last 24 hours (docs/p12-noc.md §13). */
  availability24h?: number | null; outages24h?: number; flapping?: boolean };
type Target = { id: string; name: string; address: string; icon: string; group: string | null; enabled: boolean; state: string; customer: { id: string; accountRef: string; name: string } | null };

const ago = (iso: string, now: number) => {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  return m < 1 ? "just now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
};

export function PingWatchPanel({ targets, now, canManage, display, onChanged }: { targets: PingCard[]; now: number; canManage: boolean; display: boolean; onChanged: () => Promise<void> }) {
  const [managing, setManaging] = useState(false);
  const [reportId, setReportId] = useState<string | null>(null);
  const down = targets.filter((t) => t.state === "DOWN").length;
  const up = targets.filter((t) => t.state === "UP").length;
  if (!targets.length && (display || !canManage)) return null;
  return <section className="noc-panel noc-ping" aria-label="Ping watch">
    <h2><Globe size={15} aria-hidden /> Ping watch
      <span className="noc-ping-sum"><span className="noc-count ok"><LiveNumber value={up} /> up</span>{down > 0 && <span className="noc-count bad"><LiveNumber value={down} upIsGood={false} /> down</span>}</span>
      {canManage && !display && <button type="button" className="text-action noc-ping-manage" onClick={() => setManaging(true)}><Pencil size={12} aria-hidden /> Manage</button>}
    </h2>
    {!targets.length ? <p className="noc-wall-empty">No addresses yet. Use <strong>Manage</strong> to add customers&apos; IPs and special services or devices to watch.</p>
      : <ul className="noc-ping-grid">{targets.map((t) => {
        const Icon = ICON[t.icon] ?? Server;
        const tone = t.state === "UP" ? "up" : t.state === "DOWN" ? "down" : "unknown";
        const avail = t.availability24h;
        return <li key={t.id} className={`noc-ping-card ${tone} ${display ? "" : "noc-click"}`} title={`${t.name} · ${t.address}${t.customer ? ` · ${t.customer}` : ""}${t.group ? ` · ${t.group}` : ""}${display ? "" : " — click for its report"}`}
          onClick={display ? undefined : () => setReportId(t.id)} onKeyDown={display ? undefined : (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setReportId(t.id); } }} tabIndex={display ? undefined : 0} role={display ? undefined : "button"}>
          <span className="noc-ping-icon" aria-hidden><Icon size={18} /></span>
          <div className="noc-ping-text"><strong>{t.name}</strong><small><span className="nms-mono">{t.address}</span>{avail !== null && avail !== undefined && <> · <span className={avail >= 99.9 ? "tone-ok-ink" : avail >= 99 ? "tone-warn-ink" : "tone-bad-ink"}>{avail >= 99.95 ? "100" : avail.toFixed(avail >= 99 ? 2 : 1)} % 24 h</span></>}</small>
            {t.flapping && <span className="noc-flap" title={`${t.outages24h} outages in the last 24 hours: an unstable link`}>FLAPPING · {t.outages24h}× 24 h</span>}</div>
          <div className="noc-ping-state">
            <span className="noc-ping-badge">{t.state === "UNKNOWN" ? "CHECKING" : t.state}</span>
            <small>{t.state === "UP" ? `${t.rttMs === null ? "—" : `${t.rttMs.toFixed(t.rttMs < 10 ? 1 : 0)} ms`}${t.lossPct ? ` · ${Math.round(t.lossPct)} % loss` : ""}` : t.state === "DOWN" ? `for ${ago(t.since, now)}` : "first check…"}</small>
          </div>
        </li>;
      })}</ul>}
    {managing && <ManagePingWatch onClose={() => setManaging(false)} onChanged={onChanged} onReport={(id) => { setManaging(false); setReportId(id); }} />}
    {reportId && <PingReport id={reportId} onClose={() => setReportId(null)} />}
  </section>;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Something went wrong.");
  return data as T;
}

type Form = { id?: string; name: string; address: string; icon: string; group: string; customer: { id: string; label: string } | null };
const EMPTY: Form = { name: "", address: "", icon: "home", group: "", customer: null };

function ManagePingWatch({ onClose, onChanged, onReport }: { onClose: () => void; onChanged: () => Promise<void>; onReport: (id: string) => void }) {
  const [rows, setRows] = useState<Target[] | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Array<{ id: string; accountRef: string; name: string }>>([]);
  const load = useCallback(() => api<Target[]>("/api/nms/ping-targets").then(setRows).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => { void api<Array<{ id: string; accountRef: string; name: string }>>(`/api/nms/customers/search?q=${encodeURIComponent(q.trim())}`).then(setFound).catch(() => setFound([])); }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const changed = async () => { await Promise.all([load(), onChanged()]); };
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    const body = { name: form.name.trim(), address: form.address.trim(), icon: form.icon, group: form.group.trim() || null, customerId: form.customer?.id ?? null };
    try {
      if (form.id) await api(`/api/nms/ping-targets/${form.id}`, { method: "PATCH", body: JSON.stringify(body) });
      else await api("/api/nms/ping-targets", { method: "POST", body: JSON.stringify(body) });
      setForm(EMPTY); setQ(""); await changed();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setBusy(false); }
  };
  const act = async (t: Target, init: RequestInit, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    try { await api(`/api/nms/ping-targets/${t.id}`, init); await changed(); } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); }
  };
  const groups = [...new Set((rows ?? []).map((r) => r.group).filter((g): g is string => !!g))].sort();

  return <div className="nms-chart-modal" role="dialog" aria-modal="true" aria-label="Manage ping watch" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="nms-chart-modal-box noc-ping-modal">
      <div className="nms-chart-modal-bar"><h2><Globe size={16} aria-hidden /> Ping watch addresses</h2><button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
      <p className="noc-wall-empty">Each address is pinged every 30 seconds. It turns red after two failed checks in a row and green on the first reply; the wall can say it out loud.</p>
      <form className="noc-ping-form" onSubmit={(e) => void save(e)}>
        <div className="bill-row">
          <label><span className="field-label">Name</span><input className="text-input" required minLength={2} maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Ada Obi home router" /></label>
          <label><span className="field-label">IP address</span><input className="text-input nms-mono" required value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="e.g. 102.220.173.20" /></label>
          <label><span className="field-label">Group (optional)</span><input className="text-input" list="noc-ping-groups" maxLength={40} value={form.group} onChange={(e) => setForm({ ...form, group: e.target.value })} placeholder="e.g. VIP customers, Services" />
            <datalist id="noc-ping-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist></label>
        </div>
        <fieldset className="noc-icon-picker"><legend className="field-label">Icon</legend>
          {PING_ICONS.map(({ key, label, Icon }) => <button key={key} type="button" className={form.icon === key ? "on" : ""} aria-pressed={form.icon === key} title={label} aria-label={label} onClick={() => setForm({ ...form, icon: key })}><Icon size={18} /></button>)}
          <small className="nms-sub">{PING_ICONS.find((i) => i.key === form.icon)?.label}</small>
        </fieldset>
        <div className="bill-row">
          <label><span className="field-label">Customer (optional)</span>
            {form.customer ? <span className="noc-ping-customer">{form.customer.label} <button type="button" className="text-action" onClick={() => setForm({ ...form, customer: null })}>Change</button></span>
              : <input className="text-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search account or name" />}</label>
          <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" /> : <Plus size={13} aria-hidden />} {form.id ? "Save changes" : "Add to ping watch"}</button>
          {form.id && <button type="button" className="text-action" onClick={() => setForm(EMPTY)}>Cancel edit</button>}
        </div>
        {!form.customer && found.length > 0 && <ul className="desk-list">{found.map((c) => <li key={c.id}><button type="button" onClick={() => { setForm({ ...form, customer: { id: c.id, label: `${c.accountRef} · ${c.name}` }, name: form.name || c.name }); setQ(""); setFound([]); }}><strong>{c.name}</strong><small>{c.accountRef}</small></button></li>)}</ul>}
      </form>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!rows ? <p className="noc-wall-empty">Loading…</p> : !rows.length ? <p className="noc-wall-empty">No addresses yet.</p>
        : <table className="data-table compact"><thead><tr><th /><th>Name</th><th>Address</th><th>Group</th><th>Customer</th><th>Status</th><th /></tr></thead>
          <tbody>{rows.map((t) => { const Icon = ICON[t.icon] ?? Server; return <tr key={t.id} className={t.enabled ? "" : "muted"}>
            <td><Icon size={15} aria-hidden /></td><td><strong>{t.name}</strong></td><td className="nms-mono">{t.address}</td><td>{t.group ?? "—"}</td>
            <td>{t.customer ? `${t.customer.accountRef} · ${t.customer.name}` : "—"}</td>
            <td><span className={`noc-ping-dot ${!t.enabled ? "unknown" : t.state === "UP" ? "up" : t.state === "DOWN" ? "down" : "unknown"}`} />{t.enabled ? (t.state === "UNKNOWN" ? "Checking" : t.state === "UP" ? "Up" : "Down") : "Paused"}</td>
            <td className="noc-ping-row-actions">
              <button type="button" className="icon-button small" title="Report: outages, availability, response time" aria-label={`Report for ${t.name}`} onClick={() => onReport(t.id)}><FileText size={13} /></button>
              <button type="button" className="icon-button small" title="Edit" aria-label={`Edit ${t.name}`} onClick={() => setForm({ id: t.id, name: t.name, address: t.address, icon: t.icon, group: t.group ?? "", customer: t.customer ? { id: t.customer.id, label: `${t.customer.accountRef} · ${t.customer.name}` } : null })}><Pencil size={13} /></button>
              <button type="button" className="icon-button small" title={t.enabled ? "Pause (stop checking)" : "Resume"} aria-label={t.enabled ? `Pause ${t.name}` : `Resume ${t.name}`} onClick={() => void act(t, { method: "PATCH", body: JSON.stringify({ enabled: !t.enabled }) })}>{t.enabled ? <Pause size={13} /> : <Play size={13} />}</button>
              <button type="button" className="icon-button small" title="Remove" aria-label={`Remove ${t.name}`} onClick={() => void act(t, { method: "DELETE" }, `Stop watching ${t.name} (${t.address})? Its up/down history goes with it.`)}><Trash2 size={13} /></button>
            </td></tr>; })}</tbody></table>}
    </div>
  </div>;
}

type Report = {
  target: { id: string; name: string; address: string; icon: string; group: string | null; enabled: boolean; state: string; stateSince: string; lastRttMs: number | null; lastLossPct: number | null; lastCheckedAt: string | null; createdAt: string; customer: { accountRef: string; name: string } | null };
  days: number; at: string;
  windows: Array<{ key: string; hours: number; summary: { monitoredMs: number; unplannedMs: number; availabilityPct: number | null; outages: number; longestMs: number; mttrMs: number | null } }>;
  outages: Array<{ from: string; to: string | null; minutes: number; startedBefore: boolean }>;
  paused: Array<{ from: string; to: string | null }>;
  flapping: boolean; outages24h: number;
  series: Array<{ hour: string; checks: number; failPct: number | null; rttAvg: number | null; rttMax: number | null; lossAvg: number | null }>;
};
const span = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "under a minute" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
};
const stamp = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** One address's record: status, availability, response time and loss per hour, every outage. */
function PingReport({ id, onClose }: { id: string; onClose: () => void }) {
  const [days, setDays] = useState(1);
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    api<Report>(`/api/nms/ping-targets/${id}/report?days=${days}`).then((d) => { if (alive) { setR(d); setError(""); } }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : "Unable to load."); });
    return () => { alive = false; };
  }, [id, days]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const Icon = r ? ICON[r.target.icon] ?? Server : Server;
  const tone = r?.target.state === "UP" ? "up" : r?.target.state === "DOWN" ? "down" : "unknown";
  return <div className="nms-chart-modal" role="dialog" aria-modal="true" aria-label="Ping watch report" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="nms-chart-modal-box noc-report">
      <div className="nms-chart-modal-bar">
        <div className={`noc-report-title ${tone}`}>
          <span className="noc-ping-icon" aria-hidden><Icon size={20} /></span>
          <div><h2>{r?.target.name ?? "Loading…"}</h2>
            {r && <small><span className="nms-mono">{r.target.address}</span>{r.target.customer ? ` · ${r.target.customer.accountRef} · ${r.target.customer.name}` : ""}{r.target.group ? ` · ${r.target.group}` : ""} · watched since {new Date(r.target.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</small>}</div>
        </div>
        <div className="noc-history-nav">
          {[1, 7, 30].map((d) => <button key={d} type="button" className={`nms-chip ${days === d ? "active" : ""}`} aria-pressed={days === d} onClick={() => setDays(d)}>{d === 1 ? "24 h" : `${d} days`}</button>)}
          {r && <a className="soft-button" href={`/api/nms/ping-targets/${id}/report?days=30&format=csv`}><Download size={13} aria-hidden /> Outages CSV</a>}
          <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
        </div>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!r ? <p className="noc-wall-empty"><LoaderCircle size={13} className="spin" /> Loading…</p> : <>
        <div className={`noc-report-status ${tone}`}>
          <strong>{!r.target.enabled ? "PAUSED" : r.target.state === "UNKNOWN" ? "CHECKING" : r.target.state}</strong>
          <span>{!r.target.enabled ? "Not being checked." : r.target.state === "DOWN" ? `Not answering since ${stamp(r.target.stateSince)} (${span(Date.now() - new Date(r.target.stateSince).getTime())}).`
            : r.target.state === "UP" ? `Answering since ${stamp(r.target.stateSince)} · ${r.target.lastRttMs === null ? "—" : `${r.target.lastRttMs.toFixed(1)} ms`}${r.target.lastLossPct ? ` · ${Math.round(r.target.lastLossPct)} % loss` : ""}.` : "First checks running."}
            {r.target.lastCheckedAt ? ` Last checked ${new Date(r.target.lastCheckedAt).toLocaleTimeString("en-GB")}.` : ""}</span>
          {r.flapping && <span className="noc-flap">FLAPPING · {r.outages24h} outages in 24 h — check the link, power or radio rather than one fault</span>}
        </div>
        <div className="noc-report-tiles">{r.windows.map((w) => {
          const p = w.summary.availabilityPct;
          return <div key={w.key} className={`noc-tile ${p === null ? "" : p >= 99.9 ? "ok" : p >= 99 ? "warn" : "bad"}`}>
            <span>{w.hours === 24 ? "Last 24 hours" : w.hours === 168 ? "Last 7 days" : "Last 30 days"}</span>
            <strong>{p === null ? "—" : `${p >= 99.95 ? "100" : p.toFixed(p >= 99 ? 2 : 1)} %`}</strong>
            <small className="noc-tile-sub">{w.summary.outages ? `${w.summary.outages} outage${w.summary.outages === 1 ? "" : "s"} · ${span(w.summary.unplannedMs)} down · longest ${span(w.summary.longestMs)}${w.summary.mttrMs ? ` · back in ${span(w.summary.mttrMs)} on average` : ""}` : "No outages"}{w.summary.monitoredMs < w.hours * 3_600_000 - 60_000 ? ` · watched ${span(w.summary.monitoredMs)}` : ""}</small>
          </div>;
        })}</div>
        <section className="noc-report-chart"><h3><Activity size={14} aria-hidden /> Response time and failed checks · {days === 1 ? "last 24 hours" : `last ${days} days`}</h3>
          <TrendChart series={r.series} hours={days * 24} at={r.at} /></section>
        <section><h3>Outages · last 30 days {r.outages.length > 0 && <small className="nms-sub">({r.outages.length})</small>}</h3>
          {!r.outages.length ? <p className="noc-wall-empty ok">No outages in the last 30 days.</p>
            : <table className="data-table compact"><thead><tr><th>Stopped responding</th><th>Came back</th><th className="num">Down for</th></tr></thead>
              <tbody>{r.outages.map((o, i) => <tr key={i} className={o.to ? "" : "noc-report-ongoing"}>
                <td>{o.startedBefore ? "before " : ""}{stamp(o.from)}</td><td>{o.to ? stamp(o.to) : <strong className="tone-bad-ink">still down</strong>}</td><td className="num">{span(o.minutes * 60_000)}</td></tr>)}</tbody></table>}
          {r.paused.length > 0 && <p className="noc-wall-empty">Paused (not counted): {r.paused.map((p) => `${stamp(p.from)} – ${p.to ? stamp(p.to) : "now"}`).join("; ")}.</p>}
          <p className="noc-wall-empty">Times are when it really stopped answering (the first failed check); it is marked down after two failed checks 30 seconds apart. Paused time is not counted as down.</p>
        </section>
      </>}
    </div>
  </div>;
}

/** Hourly average response time (line), worst hour (faint) and failed checks (red bars). */
function TrendChart({ series, hours, at }: { series: Report["series"]; hours: number; at: string }) {
  const W = 900; const H = 170; const P = { l: 44, r: 10, t: 10, b: 22 };
  const end = new Date(at).getTime(); const start = end - hours * 3_600_000;
  const known = series.filter((p) => p.rttAvg !== null);
  if (!series.length) return <p className="noc-wall-empty">No checks recorded in this range yet (statistics start when the address is added).</p>;
  const maxRtt = Math.max(10, ...series.map((p) => p.rttMax ?? p.rttAvg ?? 0));
  const scale = Math.pow(10, Math.floor(Math.log10(maxRtt))); const top = Math.ceil(maxRtt / scale) * scale;
  const x = (iso: string) => P.l + ((new Date(iso).getTime() + 1_800_000 - start) / (end - start)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - v / top) * (H - P.t - P.b);
  const barW = Math.max(1.5, ((W - P.l - P.r) / hours) * 0.8);
  const line = (key: "rttAvg" | "rttMax") => series.filter((p) => p[key] !== null).map((p, i) => `${i ? "L" : "M"}${x(p.hour).toFixed(1)},${y(p[key]!).toFixed(1)}`).join(" ");
  const ticks = [0, top / 2, top];
  const labels = hours <= 24 ? [0, 6, 12, 18, 24] : hours <= 168 ? [0, 48, 96, 144, 168] : [0, 168, 336, 504, 720];
  return <svg className="noc-trend" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Response time: average ${known.length ? (known.reduce((a, p) => a + p.rttAvg!, 0) / known.length).toFixed(1) : "—"} ms`}>
    {ticks.map((v) => <g key={v}><line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} className="noc-trend-grid" /><text x={P.l - 6} y={y(v) + 3} textAnchor="end" className="noc-trend-label">{v} ms</text></g>)}
    {series.filter((p) => p.failPct).map((p) => <rect key={p.hour} x={x(p.hour) - barW / 2} y={P.t + (1 - p.failPct! / 100) * (H - P.t - P.b)} width={barW} height={(p.failPct! / 100) * (H - P.t - P.b)} className="noc-trend-fail"><title>{`${new Date(p.hour).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit" })}: ${p.failPct} % of checks failed`}</title></rect>)}
    <path d={line("rttMax")} className="noc-trend-max" />
    <path d={line("rttAvg")} className="noc-trend-avg" />
    {series.map((p) => p.rttAvg === null ? null : <circle key={p.hour} cx={x(p.hour)} cy={y(p.rttAvg)} r={hours <= 24 ? 2.5 : 0} className="noc-trend-dot"><title>{`${new Date(p.hour).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit" })}: ${p.rttAvg} ms average, worst ${p.rttMax ?? "—"} ms${p.lossAvg ? `, ${p.lossAvg} % loss` : ""}, ${p.checks} checks`}</title></circle>)}
    {labels.map((h) => <text key={h} x={P.l + (h / hours) * (W - P.l - P.r)} y={H - 6} textAnchor={h === 0 ? "start" : h === hours ? "end" : "middle"} className="noc-trend-label">{h === hours ? "now" : hours <= 24 ? `−${hours - h} h` : `−${Math.round((hours - h) / 24)} d`}</text>)}
  </svg>;
}
