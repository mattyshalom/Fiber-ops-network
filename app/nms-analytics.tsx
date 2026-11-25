"use client";

import { useEffect, useState } from "react";
import { Activity, ArrowDownToLine, ArrowUpFromLine, BarChart3, History, LoaderCircle, Server, TriangleAlert, X } from "lucide-react";

/**
 * Network analytics (docs/p12-noc.md N3): response time, loss and jitter compared across devices,
 * network availability per day, traffic leaders, ports with errors, port state changes and the alarm
 * timeline. Everything comes from GET /api/nms/analytics; missing figures show "—".
 */

type Perf = { id: string; name: string; kind: string; state: string; rtt: { avg: number | null; p95: number | null; max: number | null } | null; loss: { avg: number | null; max: number | null } | null; jitter: { avg: number | null; p95: number | null } | null };
type PortTraffic = { id: string; deviceId: string; device: string; name: string; speedMbps: number | null; inAvg: number | null; outAvg: number | null; inPeak: number | null; outPeak: number | null };
type Analytics = {
  hours: number; at: string;
  performance: Perf[];
  traffic: { topIn: PortTraffic[]; topOut: PortTraffic[]; topDevices: Array<{ id: string; name: string; inAvg: number; outAvg: number; ports: number }>; monitoredPorts: number };
  errors: Array<{ id: string; deviceId: string; device: string; name: string; avgPerMin: number | null; peakPerMin: number | null; nowPerMin: number | null }>;
  changes: Array<{ id: string; deviceId: string; device: string; name: string; operStatus: string; adminStatus: string; at: string }>;
  events: Array<{ id: string; kind: string; at: string; note: string | null; by: string | null; alarm: { id: string; type: string; severity: string; title: string; deviceId: string; interfaceId: string | null } }>;
  availability: { targetPct: number; days: Array<{ day: string; availabilityPct: number | null; outages: number; downMinutes: number; worst: { id: string; name: string; downMinutes: number } | null }> };
};
export type AnalyticsLimits = { latencyMs: number; lossPct: number };

const RANGES: Array<[number, string]> = [[1, "1 h"], [6, "6 h"], [24, "24 h"], [168, "7 days"], [720, "30 days"]];
const EVENT: Record<string, string> = { OPENED: "Opened", REOPENED: "Reopened", ACKNOWLEDGED: "Acknowledged", CLEARED: "Cleared", NOTE: "Note" };

function rate(bps: number | null | undefined) {
  if (bps === null || bps === undefined) return "—";
  const u = ["b/s", "kb/s", "Mb/s", "Gb/s"]; let v = bps; let i = 0;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
const ms = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v.toFixed(v < 10 ? 1 : 0)} ms`);
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const minutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

export function AnalyticsPanel({ limits, onClose, onOpenDevice }: { limits: AnalyticsLimits; onClose: () => void; onOpenDevice: (deviceId: string, interfaceId?: string | null) => void }) {
  const [hours, setHours] = useState(24);
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => {
      setLoading(true);
      fetch(`/api/nms/analytics?hours=${hours}`, { credentials: "include", cache: "no-store" })
        .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? "Unable to load."); if (alive) { setData(d as Analytics); setError(""); } })
        .catch((e) => { if (alive) setError(e instanceof Error ? e.message : "Unable to load."); })
        .finally(() => { if (alive) setLoading(false); });
    };
    load();
    // Refresh every minute while open (short ranges change with every poll).
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [hours]);

  return <section className="panel ops-panel nms-analytics" aria-label="Network analytics">
    <div className="nms-panel-head">
      <div><span className="eyebrow">ANALYTICS</span><h2><BarChart3 size={16} aria-hidden /> Network performance and traffic</h2>
        <p className="nms-sub">{data ? `Calculated ${new Date(data.at).toLocaleTimeString("en-GB")} from collected samples${loading ? " · refreshing…" : ""}` : "Loading…"}</p></div>
      <div className="nms-range" role="group" aria-label="Time range">
        {RANGES.map(([h, label]) => <button key={h} type="button" className={`nms-chip ${hours === h ? "active" : ""}`} aria-pressed={hours === h} onClick={() => setHours(h)}>{label}</button>)}
        <button type="button" className="icon-button small" aria-label="Close analytics" onClick={onClose}><X size={14} /></button>
      </div>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Calculating…</div> : <div className="an-grid">
      <Performance rows={data.performance} limits={limits} onOpen={onOpenDevice} />
      <AvailabilityTrend data={data.availability} onOpen={onOpenDevice} />
      <Leaders title="Top inbound ports" Icon={ArrowDownToLine} rows={data.traffic.topIn} pick={(p) => p.inAvg} peak={(p) => p.inPeak} onOpen={onOpenDevice} empty={data.traffic.monitoredPorts ? "No inbound traffic in this range." : "No monitored ports yet: mark ports as monitored to keep their traffic."} />
      <Leaders title="Top outbound ports" Icon={ArrowUpFromLine} rows={data.traffic.topOut} pick={(p) => p.outAvg} peak={(p) => p.outPeak} onOpen={onOpenDevice} empty={data.traffic.monitoredPorts ? "No outbound traffic in this range." : "No monitored ports yet."} />
      <section className="an-card">
        <h3><Server size={14} aria-hidden /> Top devices by traffic</h3>
        <p className="an-note">Average in + out over each device&apos;s monitored ports.</p>
        {!data.traffic.topDevices.length ? <p className="nms-sub">No traffic recorded in this range.</p> : <ul className="an-bars">{data.traffic.topDevices.map((d) => {
          const top = data.traffic.topDevices[0].inAvg + data.traffic.topDevices[0].outAvg || 1;
          return <li key={d.id}><button type="button" className="an-link" onClick={() => onOpenDevice(d.id)}>{d.name}</button>
            <span className="an-bar an-split" aria-hidden><span className="in" style={{ width: `${(d.inAvg / top) * 100}%` }} /><span className="out" style={{ width: `${(d.outAvg / top) * 100}%` }} /></span>
            <small>↓ {rate(d.inAvg)} · ↑ {rate(d.outAvg)} · {d.ports} port{d.ports === 1 ? "" : "s"}</small></li>;
        })}</ul>}
      </section>
      <section className="an-card">
        <h3><TriangleAlert size={14} aria-hidden /> Ports with errors</h3>
        {!data.errors.length ? <p className="an-ok">No errors counted on monitored ports in this range.</p>
          : <table className="data-table compact"><thead><tr><th>Port</th><th className="num">Average / min</th><th className="num">Peak</th><th className="num">Now</th></tr></thead>
            <tbody>{data.errors.map((e) => <tr key={e.id} onClick={() => onOpenDevice(e.deviceId, e.id)} className="an-row"><td><strong>{e.device}</strong> · {e.name}</td><td className="num">{e.avgPerMin?.toFixed(1) ?? "—"}</td><td className="num">{e.peakPerMin?.toFixed(0) ?? "—"}</td><td className="num">{e.nowPerMin === null ? "—" : e.nowPerMin.toFixed(0)}</td></tr>)}</tbody></table>}
      </section>
      <section className="an-card">
        <h3><Activity size={14} aria-hidden /> Port state changes</h3>
        {!data.changes.length ? <p className="nms-sub">No port went up or down in this range.</p> : <ul className="an-feed">{data.changes.map((c) => {
          const up = c.operStatus === "up";
          return <li key={c.id} className={up ? "ok" : c.adminStatus === "down" ? "muted" : "bad"}><button type="button" className="an-link" onClick={() => onOpenDevice(c.deviceId, c.id)}>{c.device} · {c.name}</button>
            <small>{up ? "came up" : c.adminStatus === "down" ? "disabled" : "went down"} · {when(c.at)}</small></li>;
        })}</ul>}
      </section>
      <section className="an-card">
        <h3><History size={14} aria-hidden /> Recent events</h3>
        {!data.events.length ? <p className="nms-sub">No alarm activity yet.</p> : <ul className="an-feed">{data.events.map((e) => <li key={e.id} className={e.kind === "CLEARED" ? "ok" : `sev-${e.alarm.severity.toLowerCase()}`}>
          <button type="button" className="an-link" onClick={() => onOpenDevice(e.alarm.deviceId, e.alarm.interfaceId)}>{e.alarm.title}</button>
          <small>{EVENT[e.kind] ?? e.kind}{e.by ? ` by ${e.by}` : ""} · {when(e.at)}{e.note ? ` · “${e.note}”` : ""}</small></li>)}</ul>}
      </section>
    </div>}
  </section>;
}

function Performance({ rows, limits, onOpen }: { rows: Perf[]; limits: AnalyticsLimits; onOpen: (id: string) => void }) {
  const measured = rows.filter((r) => r.rtt?.avg !== null && r.rtt?.avg !== undefined);
  const scale = Math.max(limits.latencyMs, ...measured.map((r) => r.rtt!.p95 ?? r.rtt!.avg ?? 0)) || 1;
  return <section className="an-card an-wide">
    <h3><Activity size={14} aria-hidden /> Response time by device</h3>
    <p className="an-note">Bar: average round trip · tick: 95th percentile · dashed line: alarm limit ({limits.latencyMs} ms). Loss and jitter from the same ping bursts.</p>
    {!rows.length ? <p className="nms-sub">No device is pinged.</p> : <table className="data-table compact an-perf"><thead><tr><th>Device</th><th className="an-perf-bar-h">Response time</th><th className="num">Average</th><th className="num">95th</th><th className="num">Loss</th><th className="num">Jitter</th></tr></thead>
      <tbody>{rows.map((r) => {
        const avg = r.rtt?.avg ?? null; const p95 = r.rtt?.p95 ?? null;
        const tone = avg === null ? "na" : avg >= limits.latencyMs ? "bad" : avg >= limits.latencyMs * 0.66 ? "warn" : "ok";
        const loss = r.loss?.avg ?? null;
        const lossTone = loss === null ? "na" : loss >= limits.lossPct ? "bad" : loss > 0 ? "warn" : "ok";
        return <tr key={r.id} className="an-row" onClick={() => onOpen(r.id)}>
          <td><strong>{r.name}</strong>{r.state !== "UP" && <small className="nms-sub">{r.state.toLowerCase()}</small>}</td>
          <td className="an-perf-bar">{avg === null ? <span className="fl-na">no replies in this range</span> : <span className="an-track">
            <span className={`an-fill fl-bg-${tone}`} style={{ width: `${(avg / scale) * 100}%` }} />
            {p95 !== null && <span className="an-tick" style={{ left: `${Math.min(100, (p95 / scale) * 100)}%` }} title={`95th percentile ${ms(p95)}`} />}
            <span className="an-limit" style={{ left: `${Math.min(100, (limits.latencyMs / scale) * 100)}%` }} aria-hidden />
          </span>}</td>
          <td className={`num fl-${tone}`}>{ms(avg)}</td><td className="num">{ms(p95)}</td>
          <td className={`num fl-${lossTone}`}>{loss === null ? "—" : `${loss.toFixed(loss < 10 ? 1 : 0)} %`}</td><td className="num">{ms(r.jitter?.avg)}</td>
        </tr>;
      })}</tbody></table>}
  </section>;
}

function AvailabilityTrend({ data, onOpen }: { data: Analytics["availability"]; onOpen: (id: string) => void }) {
  const known = data.days.filter((d) => d.availabilityPct !== null).map((d) => d.availabilityPct!);
  const floor = Math.min(data.targetPct - 1, ...known, 100);
  const base = Math.max(0, Math.floor(floor / 5) * 5);
  const y = (v: number) => ((v - base) / (100 - base)) * 100;
  const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
  return <section className="an-card an-wide">
    <h3><BarChart3 size={14} aria-hidden /> Network availability · last 30 days</h3>
    <p className="an-note">All devices, weighted by monitored time; planned maintenance excluded. Target {data.targetPct} %{avg !== null ? ` · 30-day average ${avg.toFixed(2)} %` : ""}. Scale {base}–100 %.</p>
    <div className="an-columns" role="img" aria-label="Availability per day">
      <span className="an-target" style={{ bottom: `${y(data.targetPct)}%` }} aria-hidden />
      {data.days.map((d) => {
        const v = d.availabilityPct;
        const tone = v === null ? "na" : v >= data.targetPct ? "ok" : v >= 99 ? "warn" : "bad";
        const label = `${d.day}: ${v === null ? "not monitored" : `${v.toFixed(3)} %`}${d.outages ? ` · ${d.outages} outage(s), ${minutes(d.downMinutes)} down` : ""}${d.worst ? ` · worst: ${d.worst.name} (${minutes(d.worst.downMinutes)})` : ""}`;
        return <button key={d.day} type="button" className={`an-col fl-bg-${tone}`} style={{ height: `${v === null ? 2 : Math.max(2, y(v))}%` }} title={label} aria-label={label}
          onClick={() => d.worst && onOpen(d.worst.id)} disabled={!d.worst} />;
      })}
    </div>
    <div className="an-axis"><span>{data.days[0]?.day.slice(5)}</span><span>today</span></div>
  </section>;
}

function Leaders({ title, Icon, rows, pick, peak, onOpen, empty }: { title: string; Icon: typeof Activity; rows: PortTraffic[]; pick: (p: PortTraffic) => number | null; peak: (p: PortTraffic) => number | null; onOpen: (deviceId: string, interfaceId?: string | null) => void; empty: string }) {
  const top = rows.length ? pick(rows[0]) ?? 1 : 1;
  return <section className="an-card">
    <h3><Icon size={14} aria-hidden /> {title}</h3>
    <p className="an-note">Average over the range (peak in brackets); share of port speed where known.</p>
    {!rows.length ? <p className="nms-sub">{empty}</p> : <ul className="an-bars">{rows.map((p) => {
      const v = pick(p) ?? 0;
      const util = p.speedMbps ? (v / (p.speedMbps * 1e6)) * 100 : null;
      return <li key={p.id}><button type="button" className="an-link" onClick={() => onOpen(p.deviceId, p.id)}>{p.device} · {p.name}</button>
        <span className="an-bar" aria-hidden><span className={util !== null && util >= 80 ? "warn" : ""} style={{ width: `${(v / (top || 1)) * 100}%` }} /></span>
        <small>{rate(v)} ({rate(peak(p))}){util !== null ? ` · ${util.toFixed(util < 10 ? 1 : 0)} % of ${p.speedMbps! >= 1000 ? `${p.speedMbps! / 1000} G` : `${p.speedMbps} M`}` : ""}</small></li>;
    })}</ul>}
  </section>;
}
