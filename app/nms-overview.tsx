"use client";

import { LiveNumber } from "@/app/live-number";
import { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, CircleHelp, Clock3, Network, Server, XCircle, type LucideIcon } from "lucide-react";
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
type PickPort = { id: string; deviceName: string; name: string; alias: string | null; countsInTotal: boolean };
type Bandwidth = {
  limitPct: number; ports: PickPort[];
  selected: { id: string; deviceName: string; name: string } | null;
  total: { ports: number; points: Array<{ t: string; inBps: number; outBps: number; ports: number }>; peakInBps: number | null; peakOutBps: number | null };
};
const PICK_KEY = "fiberops.nms.trafficPort";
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
  const lastUrl = useRef(url);
  useEffect(() => {
    // A different address (another port picked) loads at once.
    if (Date.now() - last.current < REFRESH_MS && data && lastUrl.current === url) return;
    last.current = Date.now(); lastUrl.current = url;
    let cancelled = false;
    fetch(url, { credentials: "include" }).then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled && d) setData(d as T); }).catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, trigger]);
  return data;
}

/** Fleet totals for the second row of tiles (docs/p12-noc.md N2); null = not known yet. */
export type FleetTotals = { devices: number; interfaces: number | null; interfacesUp: number | null; monitoredInterfaces: number | null; performance: number; stale: number; attention: number };
type HealthFilter = "" | "attention" | "performance" | "stale";

export function NetworkOverview({ summary, deviceCount, loading, stateFilter, onStateFilter, alarms, busiest, refreshKey, onOpenPort, onShowBandwidth, onShowAvailability, fleet, healthFilter = "", onHealthFilter }: {
  summary: Record<string, number>; deviceCount: number; loading: boolean;
  stateFilter: string; onStateFilter: (key: StateKey | "") => void;
  fleet?: FleetTotals; healthFilter?: HealthFilter; onHealthFilter?: (f: HealthFilter) => void;
  alarms: ActiveAlarms | null; busiest: BusyPort[]; refreshKey: unknown;
  onOpenPort: (deviceId: string, interfaceId: string | null) => void; onShowBandwidth: () => void; onShowAvailability: () => void;
}) {
  // Which traffic the card shows: the counted ports added up (""), or one port; remembered in this browser.
  const [pick, setPick] = useState("");
  useEffect(() => { try { setPick(localStorage.getItem(PICK_KEY) ?? ""); } catch { /* no storage */ } }, []);
  const choose = (id: string) => { setPick(id); try { if (id) localStorage.setItem(PICK_KEY, id); else localStorage.removeItem(PICK_KEY); } catch { /* no storage */ } };
  const loaded = useThrottledFetch<Bandwidth & { error?: string }>(`/api/nms/bandwidth?hours=24${pick ? `&port=${pick}` : ""}`, refreshKey);
  // A remembered port that is no longer monitored falls back to the total.
  useEffect(() => { if (pick && loaded?.ports && !loaded.ports.some((p) => p.id === pick)) choose(""); }, [pick, loaded]);
  const bandwidth = loaded?.total ? loaded : null;
  const picked = bandwidth?.selected ?? null;
  const counted = bandwidth?.ports.filter((p) => p.countsInTotal).length ?? 0;
  const byDevice = new Map<string, PickPort[]>();
  for (const p of [...(bandwidth?.ports ?? [])].sort((a, b) => a.deviceName.localeCompare(b.deviceName) || a.name.localeCompare(b.name, undefined, { numeric: true }))) byDevice.set(p.deviceName, [...(byDevice.get(p.deviceName) ?? []), p]);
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
          <strong>{loading ? "—" : <LiveNumber value={count} upIsGood={s.key === "UP"} />}</strong>
          <small>{active ? "Showing only these · click to clear" : `of ${deviceCount} device${deviceCount === 1 ? "" : "s"}`}</small>
        </button>;
      })}
      <div className={`nms-widget nms-ov-state ${severe ? "tone-bad lit" : "tone-ok"}`}>
        <span className="nms-ov-label">{severe ? <XCircle size={13} aria-hidden /> : <CheckCircle2 size={13} aria-hidden />} Active alarms</span>
        <strong><LiveNumber value={openAlarms} upIsGood={false} /></strong>
        <small>{alarms ? `${severe} critical or major · ${alarms.unacknowledged} not acknowledged` : ""}</small>
      </div>
      <button type="button" className={`nms-widget nms-ov-state ${availOk ? "tone-ok" : "tone-warn lit"}`} onClick={onShowAvailability}>
        <span className="nms-ov-label">{availOk ? <CheckCircle2 size={13} aria-hidden /> : <AlertTriangle size={13} aria-hidden />} Availability this month</span>
        <strong>{avail === null ? "—" : `${avail >= 99 ? avail.toFixed(2) : avail.toFixed(1)} %`}</strong>
        <small>{availability ? `target ${availability.targetPct} % · ${availability.overall.outages} outage${availability.overall.outages === 1 ? "" : "s"}` : ""}</small>
      </button>
    </div>

    {fleet && <div className="nms-ov-tiles nms-ov-fleet" aria-label="Fleet">
      <div className="nms-widget nms-ov-state tone-info">
        <span className="nms-ov-label"><Server size={13} aria-hidden /> Registered devices</span>
        <strong>{loading ? "—" : <LiveNumber value={fleet.devices} neutral />}</strong>
        <small>{(summary.UP ?? 0) + (summary.DEGRADED ?? 0)} answering · {summary.DOWN ?? 0} down</small>
      </div>
      <div className="nms-widget nms-ov-state tone-info">
        <span className="nms-ov-label"><Network size={13} aria-hidden /> Interfaces up</span>
        <strong><LiveNumber value={fleet.interfacesUp} /><small className="nms-ov-of"> / <LiveNumber value={fleet.interfaces} neutral /></small></strong>
        <small>{fleet.monitoredInterfaces === null ? "" : `${fleet.monitoredInterfaces} monitored with traffic history`}</small>
      </div>
      {([
        { key: "attention", label: "Needs attention", count: fleet.attention, Icon: AlertTriangle, hint: "down, alarming, stale or over a limit" },
        { key: "performance", label: "Performance issues", count: fleet.performance, Icon: Activity, hint: "answering, but loss, latency, CPU, memory or heat over the limit" },
        { key: "stale", label: "Stale data", count: fleet.stale, Icon: Clock3, hint: "not polled for three intervals" },
      ] as const).map((t) => {
        const active = healthFilter === t.key;
        return <button type="button" key={t.key} className={`nms-widget nms-ov-state ${t.count ? (t.key === "attention" ? "tone-bad lit" : "tone-warn lit") : "tone-ok"} ${active ? "active" : ""}`} aria-pressed={active}
          onClick={() => onHealthFilter?.(active ? "" : t.key)} title={t.hint}>
          <span className="nms-ov-label"><t.Icon size={13} aria-hidden /> {t.label}</span>
          <strong>{loading ? "—" : <LiveNumber value={t.count} upIsGood={false} />}</strong>
          <small>{active ? "Showing only these · click to clear" : t.hint}</small>
        </button>;
      })}
    </div>}

    <div className="nms-ov-row">
      <section className="nms-widget nms-ov-traffic">
        <div className="nms-ov-head"><h3>{picked ? `${picked.name} · ${picked.deviceName}` : "Network traffic"} · last 24 h</h3>
          <span className="nms-ov-pick">
            {bandwidth && bandwidth.ports.length > 0 && <select className="select-input" aria-label="Traffic to show" value={pick} onChange={(e) => choose(e.target.value)}>
              <option value="">Network total ({counted} counted port{counted === 1 ? "" : "s"})</option>
              {[...byDevice.entries()].map(([device, list]) => <optgroup key={device} label={device}>{list.map((p) => <option key={p.id} value={p.id}>{p.name}{p.alias && p.alias !== p.name ? ` · ${p.alias}` : ""}{p.countsInTotal ? " (counted)" : ""}</option>)}</optgroup>)}
            </select>}
            <button type="button" className="text-action" onClick={onShowBandwidth}>Bandwidth details</button>
          </span></div>
        {!bandwidth ? <p className="nms-sub">Adding up traffic…</p>
          : bandwidth.total.ports === 0 ? <p className="nms-hint">Pick a port above to see its traffic, or mark your upstream and transit ports as <strong>Counts in total</strong> (Bandwidth details) to see the whole network&apos;s traffic here.</p>
          : !bandwidth.total.points.length ? <p className="nms-hint">{picked ? "No traffic recorded on this port in the last 24 hours." : "No traffic recorded on the counted ports yet."}</p>
          : <TotalChart points={bandwidth.total.points} />}
      </section>
      <div className="nms-ov-side">
        <section className="nms-widget nms-ov-now">
          <h3>Traffic now</h3>
          <p className="nms-ov-rate"><span>In</span><strong>{formatRate(latest?.inBps ?? null)}</strong></p>
          <p className="nms-ov-rate"><span>Out</span><strong>{formatRate(latest?.outBps ?? null)}</strong></p>
          <small className="nms-sub">{picked ? `on ${picked.name}` : bandwidth?.total.ports ? `over ${bandwidth.total.ports} counted port${bandwidth.total.ports === 1 ? "" : "s"}` : "no ports counted yet"}</small>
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
