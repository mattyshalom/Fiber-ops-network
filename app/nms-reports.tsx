"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Download, LoaderCircle, TriangleAlert, X } from "lucide-react";

/** Availability report (docs/p7-nms.md §18). */

type Summary = { monitoredMs: number; downMs: number; plannedMs: number; unplannedMs: number; availabilityPct: number | null; availabilityAllPct: number | null; outages: number; longestMs: number; mttrMs: number | null };
type DeviceRow = { id: string; name: string; kind: string; site: string | null; enabled: boolean; monitoredFrom: string; summary: Summary };
type PortRow = { id: string; name: string; alias: string | null; deviceId: string; deviceName: string; summary: Summary };
type Report = { range: { label: string; from: string; to: string; period: string | null; days: number | null }; targetPct: number; overall: { availabilityPct: number | null; unplannedMs: number; outages: number }; devices: DeviceRow[]; ports: PortRow[] };

const KIND: Record<string, string> = { ROUTER: "Router", SWITCH: "Switch", OLT: "OLT", SERVER: "Server", OTHER: "Other" };

export function formatDowntime(ms: number | null) {
  if (ms === null) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes === 0) return ms > 0 ? "< 1 min" : "0";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}
export const formatPct = (v: number | null) => (v === null ? "—" : `${v >= 99 ? v.toFixed(3) : v.toFixed(2)} %`);

function monthOptions(now = new Date()) {
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 15);
    return { value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, label: d.toLocaleDateString([], { month: "long", year: "numeric" }) };
  });
}

function Availability({ value, target }: { value: number | null; target: number }) {
  if (value === null) return <span className="nms-sub">—</span>;
  const ok = value >= target;
  return <span className={`nms-avail ${ok ? "ok" : "below"}`} title={ok ? `At or above the ${target} % target` : `Below the ${target} % target`}>
    {ok ? <CheckCircle2 size={12} aria-hidden /> : <TriangleAlert size={12} aria-hidden />}{formatPct(value)}{!ok && <small> below target</small>}
  </span>;
}

export function AvailabilityPanel({ onClose, onOpenDevice }: { onClose: () => void; onOpenDevice: (id: string) => void }) {
  const months = monthOptions();
  const [query, setQuery] = useState(`period=${months[0].value}`);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setReport(null); setError("");
    fetch(`/api/nms/reports/availability?${query}`, { credentials: "include" })
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? "Unable to load the report."); return d as Report; })
      .then((d) => { if (!cancelled) setReport(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Unable to load the report."); });
    return () => { cancelled = true; };
  }, [query]);

  const label = report ? (report.range.period ? months.find((m) => m.value === report.range.period)?.label ?? report.range.period : report.range.label) : "";
  return <section className="panel ops-panel nms-report" aria-label="Availability report">
    <div className="ops-panel-heading">
      <div><span className="eyebrow">REPORTS</span><h2>Availability{label ? ` · ${label}` : ""}</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
    <div className="nms-report-controls">
      <div className="nms-range" role="group" aria-label="Period">
        <button type="button" className={`nms-chip ${query === `period=${months[0].value}` ? "active" : ""}`} onClick={() => setQuery(`period=${months[0].value}`)}>This month</button>
        <button type="button" className={`nms-chip ${query === `period=${months[1].value}` ? "active" : ""}`} onClick={() => setQuery(`period=${months[1].value}`)}>Last month</button>
        <button type="button" className={`nms-chip ${query === "days=30" ? "active" : ""}`} onClick={() => setQuery("days=30")}>Last 30 days</button>
        <select className="select-input compact" aria-label="Month" value={query.startsWith("period=") ? query.slice(7) : ""} onChange={(e) => e.target.value && setQuery(`period=${e.target.value}`)}>
          <option value="">Choose a month…</option>
          {months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </div>
      <a className="soft-button" href={`/api/nms/reports/availability?${query}&format=csv`} download><Download size={14} /> Download CSV</a>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!report && !error ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Working out availability…</div> : report && <>
      <div className="nms-report-tiles">
        <div><span>Network availability</span><strong>{formatPct(report.overall.availabilityPct)}</strong><small>excluding planned maintenance · target {report.targetPct} %</small></div>
        <div><span>Unplanned downtime</span><strong>{formatDowntime(report.overall.unplannedMs)}</strong><small>all devices together</small></div>
        <div><span>Outages</span><strong>{report.overall.outages}</strong><small>{report.devices.filter((d) => (d.summary.availabilityPct ?? 100) < report.targetPct).length} device(s) below target</small></div>
      </div>
      {!report.devices.length ? <div className="ops-empty">No devices were monitored in this period.</div> : <div className="table-wrap"><table className="data-table nms-report-table">
        <thead><tr><th>Device</th><th>Type</th><th>Availability</th><th className="num">Unplanned downtime</th><th className="num">Outages</th><th className="num">Longest</th><th className="num">Average restore</th><th className="num">Planned</th></tr></thead>
        <tbody>{report.devices.map((d) => <tr key={d.id}>
          <td><button type="button" className="text-action" onClick={() => onOpenDevice(d.id)}>{d.name}</button>{d.site && <small className="nms-sub">{d.site}</small>}{new Date(d.monitoredFrom) > new Date(report.range.from) && <small className="nms-sub">monitored from {new Date(d.monitoredFrom).toLocaleDateString([], { day: "numeric", month: "short" })}</small>}</td>
          <td>{KIND[d.kind] ?? d.kind}</td>
          <td><Availability value={d.summary.availabilityPct} target={report.targetPct} /></td>
          <td className="num">{formatDowntime(d.summary.unplannedMs)}</td>
          <td className="num">{d.summary.outages}</td>
          <td className="num">{d.summary.outages ? formatDowntime(d.summary.longestMs) : "—"}</td>
          <td className="num">{formatDowntime(d.summary.mttrMs)}</td>
          <td className="num">{d.summary.plannedMs ? formatDowntime(d.summary.plannedMs) : "—"}</td>
        </tr>)}</tbody>
      </table></div>}
      {report.ports.length > 0 && <>
        <h3 className="nms-report-sub">Ports that keep history</h3>
        <div className="table-wrap"><table className="data-table nms-report-table">
          <thead><tr><th>Port</th><th>Device</th><th>Availability</th><th className="num">Unplanned downtime</th><th className="num">Outages</th><th className="num">Longest</th></tr></thead>
          <tbody>{report.ports.map((p) => <tr key={p.id}>
            <td><strong className="nms-name">{p.name}</strong>{p.alias && <small className="nms-sub">{p.alias}</small>}</td>
            <td><button type="button" className="text-action" onClick={() => onOpenDevice(p.deviceId)}>{p.deviceName}</button></td>
            <td><Availability value={p.summary.availabilityPct} target={report.targetPct} /></td>
            <td className="num">{formatDowntime(p.summary.unplannedMs)}</td>
            <td className="num">{p.summary.outages}</td>
            <td className="num">{p.summary.outages ? formatDowntime(p.summary.longestMs) : "—"}</td>
          </tr>)}</tbody>
        </table></div>
      </>}
      <p className="nms-hint">Outages are measured from the moment a device or port is reported down (two missed polls for a device) until it recovers, so each starts about one poll interval after the real failure. Time inside a maintenance window counts as planned. A port also counts as down while its device is down.</p>
    </>}
  </section>;
}
