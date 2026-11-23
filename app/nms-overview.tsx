"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleHelp, XCircle, type LucideIcon } from "lucide-react";
import type { ActiveAlarms } from "@/app/nms-alarms";
import { formatRate, TotalChart } from "@/app/nms-bandwidth";
import { ArcMeter } from "@/app/nms-dashboard";

/**
 * Network monitoring overview, dashboard style (docs/p7-nms.md §22): device
 * states and headline figures as tiles, the network traffic of the last 24 hours,
 * and the busiest ports as meters against the utilisation limit. The alarms and
 * the device list follow below it on the page.
 */

type StateKey = "UP" | "DEGRADED" | "DOWN" | "UNKNOWN";
type BusyPort = { id: string; deviceId: string; deviceName: string; name: string; alias: string | null; speedMbps: number; inBps: number | null; outBps: number | null; monitored: boolean; utilization: number };
type Bandwidth = { limitPct: number; total: { ports: number; points: Array<{ t: string; inBps: number; outBps: number; ports: number }>; peakInBps: number | null; peakOutBps: number | null } };
type Availability = { targetPct: number; overall: { availabilityPct: number | null; outages: number } };

const STATE_TILES: Array<{ key: StateKey; label: string; tone: string; Icon: LucideIcon }> = [
  { key: "UP", label: "Up", tone: "ok", Icon: CheckCircle2 },
  { key: "DEGRADED", label: "Degraded", tone: "warn", Icon: AlertTriangle },
  { key: "DOWN", label: "Down", tone: "bad", Icon: XCircle },
  { key: "UNKNOWN", label: "Not polled or paused", tone: "none", Icon: CircleHelp },
];
const REFRESH_MS = 60_000;

/** Bandwidth and availability are recalculated at most once a minute, however often live updates arrive. */
function useThrottledFetch<T>(url: string, trigger: unknown) {
  const [data, setData] = useState<T | null>(null);
  const last = useRef(0);
  useEffect(() => {
    if (Date.now() - last.current < REFRESH_MS && data) return;
    last.current = Date.now();
    let cancelled = false;
    fetch(url, { credentials: "include" }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled && d) setData(d as T); }).catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, trigger]);
  return data;
}

export function NetworkOverview({ summary, deviceCount, loading, stateFilter, onStateFilter, alarms, busiest, refreshKey, onOpenPort, onShowBandwidth, onShowAvailability }: {
  summary: Record<string, number>; deviceCount: number; loading: boolean;
  stateFilter: string; onStateFilter: (key: StateKey | "") => void;
  alarms: ActiveAlarms | null; busiest: BusyPort[]; refreshKey: unknown;
  onOpenPort: (deviceId: string, interfaceId: string | null) => void; onShowBandwidth: () => void; onShowAvailability: () => void;
}) {
  const bandwidth = useThrottledFetch<Bandwidth>("/api/nms/bandwidth?hours=24", refreshKey);
  const month = new Date().toISOString().slice(0, 7);
  const availability = useThrottledFetch<Availability>(`/api/nms/reports/availability?period=${month}`, refreshKey);
  const limit = bandwidth?.limitPct ?? 85;
  const severe = (alarms?.counts.CRITICAL ?? 0) + (alarms?.counts.MAJOR ?? 0);
  const openAlarms = alarms ? Object.values(alarms.counts).reduce((a, b) => a + b, 0) : null;
  const latest = bandwidth?.total.points.at(-1) ?? null;
  const avail = availability?.overall.availabilityPct ?? null;
  const availOk = avail === null || avail >= (availability?.targetPct ?? 99.9);

  return <div className="nms-overview">
    <div className="nms-ov-tiles">
      {STATE_TILES.map((s) => {
        const count = s.key === "UNKNOWN" ? (summary.UNKNOWN ?? 0) + (summary.PAUSED ?? 0) : summary[s.key] ?? 0;
        const active = stateFilter === s.key;
        return <button type="button" key={s.key} className={`nms-widget nms-ov-state tone-${s.tone} ${count && s.tone !== "ok" && s.tone !== "none" ? "lit" : ""} ${active ? "active" : ""}`} aria-pressed={active} onClick={() => onStateFilter(active ? "" : s.key)}>
          <span className="nms-ov-label"><s.Icon size={13} aria-hidden /> {s.label}</span>
          <strong>{loading ? "—" : count}</strong>
          <small>{active ? "Showing only these · click to clear" : `of ${deviceCount} device${deviceCount === 1 ? "" : "s"}`}</small>
        </button>;
      })}
      <div className={`nms-widget nms-ov-state ${severe ? "tone-bad lit" : "tone-ok"}`}>
        <span className="nms-ov-label">{severe ? <XCircle size={13} aria-hidden /> : <CheckCircle2 size={13} aria-hidden />} Active alarms</span>
        <strong>{openAlarms ?? "—"}</strong>
        <small>{alarms ? `${severe} critical or major · ${alarms.unacknowledged} not acknowledged` : ""}</small>
      </div>
      <button type="button" className={`nms-widget nms-ov-state ${availOk ? "tone-ok" : "tone-warn lit"}`} onClick={onShowAvailability}>
        <span className="nms-ov-label">{availOk ? <CheckCircle2 size={13} aria-hidden /> : <AlertTriangle size={13} aria-hidden />} Availability this month</span>
        <strong>{avail === null ? "—" : `${avail >= 99 ? avail.toFixed(2) : avail.toFixed(1)} %`}</strong>
        <small>{availability ? `target ${availability.targetPct} % · ${availability.overall.outages} outage${availability.overall.outages === 1 ? "" : "s"}` : ""}</small>
      </button>
    </div>

    <div className="nms-ov-row">
      <section className="nms-widget nms-ov-traffic">
        <div className="nms-ov-head"><h3>Network traffic · last 24 h</h3><button type="button" className="text-action" onClick={onShowBandwidth}>Bandwidth details</button></div>
        {!bandwidth ? <p className="nms-sub">Adding up traffic…</p>
          : bandwidth.total.ports === 0 ? <p className="nms-hint">Mark your upstream and transit ports as <strong>Counts in total</strong> (Bandwidth details) to see the network&apos;s traffic here.</p>
          : !bandwidth.total.points.length ? <p className="nms-hint">No traffic recorded on the counted ports yet.</p>
          : <TotalChart points={bandwidth.total.points} />}
      </section>
      <div className="nms-ov-side">
        <section className="nms-widget nms-ov-now">
          <h3>Traffic now</h3>
          <p className="nms-ov-rate"><span>In</span><strong>{formatRate(latest?.inBps ?? null)}</strong></p>
          <p className="nms-ov-rate"><span>Out</span><strong>{formatRate(latest?.outBps ?? null)}</strong></p>
          <small className="nms-sub">{bandwidth?.total.ports ? `over ${bandwidth.total.ports} counted port${bandwidth.total.ports === 1 ? "" : "s"}` : "no ports counted yet"}</small>
        </section>
        <section className="nms-widget nms-ov-now">
          <h3>Peak today</h3>
          <p className="nms-ov-rate"><span>In</span><strong>{formatRate(bandwidth?.total.peakInBps ?? null)}</strong></p>
          <p className="nms-ov-rate"><span>Out</span><strong>{formatRate(bandwidth?.total.peakOutBps ?? null)}</strong></p>
        </section>
      </div>
    </div>

    {busiest.length > 0 && <section className="nms-ov-busiest" aria-label="Busiest ports right now">
      <div className="nms-ov-head"><h3>Busiest ports right now</h3><small className="nms-sub">Busier direction as a share of port speed · alarm at {limit} %</small></div>
      <div className="nms-ov-meters">{busiest.slice(0, 6).map((p) => <button type="button" key={p.id} className="nms-ov-meter" onClick={() => onOpenPort(p.deviceId, p.monitored ? p.id : null)} title="Open the device">
        <ArcMeter title={`${p.deviceName} · ${p.name}`} value={p.utilization * 100} limit={limit}
          caption={`↓ ${formatRate(p.inBps)} · ↑ ${formatRate(p.outBps)} of ${p.speedMbps >= 1000 ? `${p.speedMbps / 1000} Gb/s` : `${p.speedMbps} Mb/s`}`} />
      </button>)}</div>
    </section>}
  </div>;
}
