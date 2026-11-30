"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, CheckCircle2, CircleHelp, Minus, PauseCircle, XCircle } from "lucide-react";
import { TimeSeriesChart, rangeLabel } from "@/app/nms-charts";

/**
 * Device dashboard (Network monitoring → a device): arc meters for ratios
 * against their alarm limit, compact graphs with the limit and the 95th
 * percentile drawn in, and stat tiles (value, change over the last hour, a
 * small trend line). Widgets without data are left out.
 *
 * Chart rules (dataviz): a ratio against a limit is a meter whose fill carries
 * severity on a lighter track of the same hue; a single current value is a
 * stat tile; status colour always comes with an icon and words; text stays in
 * text colours.
 */

export type DashboardLimits = { cpuAvgPct: number; memoryPct: number; diskPct: number; temperatureC: number; rxLowDbm: number; utilizationPct: number; lossPct?: number; latencyMs?: number };
type Sensor = { name: string; value: number; unit: string; verified: boolean };
type Optics = { rxLoss: boolean; rxDbm: number | null };
type Port = { id: string; name: string; alias: string | null; adminStatus: string; operStatus: string; media: string; mediaOverride: string | null; speedMbps: number | null; inBps: number | null; outBps: number | null; optics: Optics | null };
export type DashboardDevice = {
  id: string; state: string; stateSince: string; pingEnabled: boolean; snmpVersion: string | null; lastRttMs: number | null; uptimeSeconds: number | null;
  /** Last ping burst (docs/p12-noc.md N1); null when not measured. */
  lastLossPct?: number | null; lastJitterMs?: number | null;
  /** Not polled for three intervals: values below are the last known. */
  stale?: boolean; dataAgeSec?: number | null; lastPolledAt?: string | null;
  cpuPct: number | null; cpuMaxPct: number | null; memoryPct: number | null; diskPct: number | null; sensors: Sensor[] | null;
  /** Each fixed disk (T8), fullest first. */
  storage?: Array<{ name: string; sizeBytes: number; usedPct: number }> | null;
  interfaces: Port[]; limits?: DashboardLimits;
};

const DEFAULT_LIMITS: DashboardLimits = { cpuAvgPct: 85, memoryPct: 90, diskPct: 90, temperatureC: 75, rxLowDbm: -18, utilizationPct: 85 };
const RANGES = [5 / 60, 15 / 60, 1, 6, 24, 48, 168, 720, 8760];

function duration(seconds: number | null) {
  if (seconds === null) return "—";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${d} d ${h} h ${m} min` : h ? `${h} h ${m} min` : `${m} min`;
}
const percent = (v: number) => `${Math.round(v)} %`;

/** Severity against a limit: the meter fill and the words under it. */
function severity(value: number, limit: number, margin: number) {
  if (value >= limit) return { tone: "bad", label: "At or over the alarm limit", Icon: XCircle } as const;
  if (value >= limit - margin) return { tone: "warn", label: "Close to the alarm limit", Icon: AlertTriangle } as const;
  return { tone: "ok", label: "Below the alarm limit", Icon: CheckCircle2 } as const;
}

/** 240° arc meter: lighter same-hue track, fill by severity, the limit marked. */
export function ArcMeter({ title, value, limit, caption }: { title: string; value: number; limit: number; caption?: string }) {
  const v = Math.max(0, Math.min(100, value));
  const s = severity(v, limit, 10);
  const cx = 100; const cy = 96; const r = 70; const start = 150; const sweep = 240;
  const point = (deg: number, radius = r) => { const a = (deg * Math.PI) / 180; return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)] as const; };
  const arc = (from: number, to: number) => {
    const [x1, y1] = point(from); const [x2, y2] = point(to);
    return `M${x1.toFixed(2)},${y1.toFixed(2)} A${r},${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)},${y2.toFixed(2)}`;
  };
  const end = start + (sweep * v) / 100;
  const limitDeg = start + (sweep * Math.min(100, limit)) / 100;
  const [lx1, ly1] = point(limitDeg, r - 12); const [lx2, ly2] = point(limitDeg, r + 12); const [tx, ty] = point(limitDeg, r + 22);
  return <section className="nms-widget nms-meter-widget">
    <h3>{title}</h3>
    <svg viewBox="-18 0 236 150" className={`nms-arc nms-arc-${s.tone}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)} aria-label={`${title}: ${Math.round(v)} %, alarm limit ${limit} %`}>
      <path className="nms-arc-track" d={arc(start, start + sweep)} />
      {v > 0.5 && <path className="nms-arc-fill" d={arc(start, Math.max(start + 1, end))} />}
      <line className="nms-arc-limit" x1={lx1} y1={ly1} x2={lx2} y2={ly2} />
      <text className="nms-arc-limit-label" x={tx} y={ty} textAnchor="middle" dominantBaseline="middle">{limit} %</text>
      <text className="nms-arc-value" x={cx} y={cy + 6} textAnchor="middle">{Math.round(v)} %</text>
      <text className="nms-arc-scale" x={point(start, r)[0]} y={point(start, r)[1] + 16} textAnchor="middle">0</text>
      <text className="nms-arc-scale" x={point(start + sweep, r)[0]} y={point(start + sweep, r)[1] + 16} textAnchor="middle">100</text>
    </svg>
    <p className={`nms-meter-status tone-${s.tone}`}><s.Icon size={12} aria-hidden /> {s.label}</p>
    {caption && <p className="nms-meter-caption">{caption}</p>}
  </section>;
}

type SeriesPoint = { t: string; avg: number };
/** Recent points of one metric for a tile's trend line. */
function useSeries(deviceId: string, metric: string | null, reloadKey: number, interfaceId?: string) {
  const [points, setPoints] = useState<SeriesPoint[] | null>(null);
  useEffect(() => {
    if (!metric) return;
    let cancelled = false;
    fetch(`/api/nms/devices/${deviceId}/samples?metric=${metric}&hours=6${interfaceId ? `&interfaceId=${interfaceId}` : ""}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (!cancelled) setPoints(d?.points ?? []); }).catch(() => { if (!cancelled) setPoints([]); });
    return () => { cancelled = true; };
  }, [deviceId, metric, reloadKey, interfaceId]);
  return points;
}

function Sparkline({ points }: { points: SeriesPoint[] }) {
  if (points.length < 2) return null;
  const values = points.map((p) => p.avg);
  const lo = Math.min(...values); const hi = Math.max(...values); const range = hi - lo || 1;
  const W = 120; const H = 30;
  const xy = values.map((v, i) => [(i / (values.length - 1)) * W, H - 3 - ((v - lo) / range) * (H - 6)] as const);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const [lx, ly] = xy[xy.length - 1];
  return <svg className="nms-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
    <path className="nms-spark-area" d={`${line}L${W},${H}L0,${H}Z`} />
    <path className="nms-spark-line" d={line} />
    <circle className="nms-spark-dot" cx={lx} cy={ly} r={2.5} />
  </svg>;
}

/** Change over the last hour from the trend points. */
function hourChange(points: SeriesPoint[] | null) {
  if (!points || points.length < 2) return null;
  const last = points[points.length - 1];
  const target = new Date(last.t).getTime() - 3_600_000;
  const before = points.reduce((best, p) => (Math.abs(new Date(p.t).getTime() - target) < Math.abs(new Date(best.t).getTime() - target) ? p : best), points[0]);
  return last.avg - before.avg;
}

function StatTile({ label, value, unit, points, upIsBad = true, format, status, note }: {
  label: string; value: string; unit?: string; points?: SeriesPoint[] | null; upIsBad?: boolean; format?: (v: number) => string;
  status?: { tone: "ok" | "warn" | "bad"; label: string } | null; note?: string;
}) {
  const change = hourChange(points ?? null);
  const significant = change !== null && Math.abs(change) >= 0.05 * Math.max(1, Math.abs(Number.parseFloat(value) || 1));
  const worse = change !== null && (upIsBad ? change > 0 : change < 0);
  return <section className="nms-widget nms-tile">
    <h3>{label}</h3>
    <p className="nms-stat-value">{value}{unit && <span className="nms-stat-unit"> {unit}</span>}
      {significant && change !== null && <span className={`nms-stat-delta ${worse ? "worse" : "better"}`} title={`${change > 0 ? "Up" : "Down"} ${format ? format(Math.abs(change)) : Math.abs(change).toFixed(1)} in the last hour`}>
        {change > 0 ? <ArrowUp size={16} aria-label="up" /> : <ArrowDown size={16} aria-label="down" />}
      </span>}
      {!significant && change !== null && <span className="nms-stat-delta steady" title="About the same as an hour ago"><Minus size={14} aria-label="steady" /></span>}
    </p>
    {status && <p className={`nms-meter-status tone-${status.tone}`}>{status.tone === "ok" ? <CheckCircle2 size={12} aria-hidden /> : <AlertTriangle size={12} aria-hidden />} {status.label}</p>}
    {note && <p className="nms-meter-caption">{note}</p>}
    {points && <Sparkline points={points} />}
  </section>;
}

function UptimeTile({ device }: { device: DashboardDevice }) {
  const up = device.state === "UP" || device.state === "DEGRADED";
  const look = device.state === "UP" ? { tone: "ok", label: "Up", Icon: CheckCircle2 }
    : device.state === "DEGRADED" ? { tone: "warn", label: "Degraded", Icon: AlertTriangle }
    : device.state === "DOWN" ? { tone: "bad", label: "Down", Icon: XCircle }
    : device.state === "PAUSED" ? { tone: "none", label: "Paused", Icon: PauseCircle }
    : { tone: "none", label: "Not polled yet", Icon: CircleHelp };
  return <section className={`nms-widget nms-uptime tone-${look.tone}`}>
    <h3>{up ? "System uptime" : "State"}</h3>
    <p className="nms-uptime-value">{up ? duration(device.uptimeSeconds) : look.label}</p>
    <p className="nms-uptime-state"><look.Icon size={14} aria-hidden /> {look.label} since {new Date(device.stateSince).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</p>
  </section>;
}

export function DeviceDashboard({ device, hours, onHours, reloadKey, onShowPort }: { device: DashboardDevice; hours: number; onHours: (h: number) => void; reloadKey: number; onShowPort?: (id: string) => void }) {
  const limits = device.limits ?? DEFAULT_LIMITS;
  const up = device.state === "UP" || device.state === "DEGRADED";
  const hottest = (device.sensors ?? []).filter((s) => s.unit === "C" && s.verified).sort((a, b) => b.value - a.value)[0] ?? null;
  const physical = device.interfaces.filter((i) => (i.mediaOverride ?? i.media) !== "VIRTUAL" && i.operStatus !== "notPresent" && i.adminStatus !== "down");
  const lit = device.interfaces.filter((i) => i.optics && !i.optics.rxLoss && i.optics.rxDbm !== null).sort((a, b) => a.optics!.rxDbm! - b.optics!.rxDbm!);
  const busiest = device.interfaces
    .filter((i) => i.operStatus === "up" && i.speedMbps && (i.mediaOverride ?? i.media) !== "VIRTUAL")
    .map((i) => ({ i, u: (Math.max(i.inBps ?? 0, i.outBps ?? 0) / (i.speedMbps! * 1e6)) * 100 }))
    .sort((a, b) => b.u - a.u)[0] ?? null;
  const rtt = useSeries(device.id, device.pingEnabled ? "rttMs" : null, reloadKey);
  const loss = useSeries(device.id, device.pingEnabled ? "lossPct" : null, reloadKey);
  const jitter = useSeries(device.id, device.pingEnabled ? "jitterMs" : null, reloadKey);
  const lossLimit = limits.lossPct ?? 10;
  const temp = useSeries(device.id, hottest ? "temperatureC" : null, reloadKey);
  const light = useSeries(device.id, lit[0] ? "rxDbm" : null, reloadKey, lit[0]?.id);
  const hasCpu = up && device.cpuPct !== null;
  const hasMemory = up && device.memoryPct !== null;
  const hasDisk = up && device.diskPct !== null;

  return <div className="nms-dashboard">
    <div className="nms-dash-head">
      <span className="eyebrow">DASHBOARD</span>
      <div className="nms-range" role="group" aria-label="Time range for all graphs">
        {RANGES.map((h) => <button type="button" key={h} className={`nms-chip ${hours === h ? "active" : ""}`} aria-pressed={hours === h} onClick={() => onHours(h)}>{rangeLabel(h)}</button>)}
      </div>
    </div>
    {device.stale && <div className="nms-stale" role="status"><AlertTriangle size={14} aria-hidden /> {device.lastPolledAt
      ? `No fresh data for ${duration(device.dataAgeSec ?? null)}: the poller has not reached this device since ${new Date(device.lastPolledAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}. Figures below are the last known.`
      : "Not polled yet: there is no data for this device. Check that the poller is running."}</div>}
    <div className="nms-dash-grid">
      {hasCpu && <>
        <ArcMeter title="CPU utilisation" value={device.cpuPct!} limit={limits.cpuAvgPct} caption={device.cpuMaxPct !== null && device.cpuMaxPct - device.cpuPct! >= 15 ? `Busiest processor ${percent(device.cpuMaxPct)}` : undefined} />
        <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={device.id} title="CPU" eyebrow="LOAD" hours={hours} reloadKey={reloadKey} fixedMax={100} compact height={170} percentileLine
          limit={{ value: limits.cpuAvgPct, label: `Alarm at ${limits.cpuAvgPct} %` }} series={[{ key: "cpu", label: "CPU utilisation", metric: "cpuPct", tone: "a" }]} format={percent} /></section>
      </>}
      <div className={`nms-dash-side ${hasCpu ? "" : "full"}`}><UptimeTile device={device} /></div>

      {hasMemory && <>
        <ArcMeter title="Memory utilisation" value={device.memoryPct!} limit={limits.memoryPct} />
        <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={device.id} title="Memory" eyebrow="LOAD" hours={hours} reloadKey={reloadKey} fixedMax={100} compact height={170} percentileLine
          limit={{ value: limits.memoryPct, label: `Alarm at ${limits.memoryPct} %` }} series={[{ key: "memory", label: "Memory utilisation", metric: "memoryPct", tone: "a" }]} format={percent} /></section>
      </>}
      <div className={`nms-dash-side nms-dash-tiles ${hasMemory ? "" : "full"}`}>
        {device.pingEnabled && <StatTile label="Response time" value={device.lastRttMs !== null ? device.lastRttMs.toFixed(device.lastRttMs < 10 ? 1 : 0) : "—"} unit="ms" points={rtt} format={(v) => `${v.toFixed(1)} ms`} />}
        {hottest && <StatTile label="Temperature" value={String(Math.round(hottest.value))} unit="°C" points={temp} format={(v) => `${v.toFixed(1)} °C`}
          status={hottest.value >= limits.temperatureC ? { tone: "bad", label: `At or over ${limits.temperatureC} °C` } : hottest.value >= limits.temperatureC - 10 ? { tone: "warn", label: `Close to ${limits.temperatureC} °C` } : null} />}
        {device.snmpVersion && <StatTile label="Ports up" value={`${physical.filter((i) => i.operStatus === "up").length}`} unit={`of ${physical.length}`} note="Enabled physical ports" />}
        {busiest && <StatTile label="Busiest port" value={percent(busiest.u)} note={busiest.i.alias ? `${busiest.i.name} · ${busiest.i.alias}` : busiest.i.name}
          status={busiest.u >= limits.utilizationPct ? { tone: "warn", label: `Over ${limits.utilizationPct} % full` } : null} />}
      </div>

      {device.pingEnabled && <>
        <div className="nms-dash-side nms-dash-tiles">
          <StatTile label="Packet loss" value={device.lastLossPct === null || device.lastLossPct === undefined ? "—" : String(Math.round(device.lastLossPct))} unit="%" points={loss} format={(v) => `${v.toFixed(1)} %`}
            note={device.lastLossPct === null || device.lastLossPct === undefined ? "Not measured yet" : "Share of pings lost, last poll"}
            status={device.lastLossPct === null || device.lastLossPct === undefined ? null : device.lastLossPct >= lossLimit ? { tone: "bad", label: `At or over ${lossLimit} %` } : device.lastLossPct > 0 ? { tone: "warn", label: "Some loss" } : { tone: "ok", label: "No loss" }} />
          <StatTile label="Jitter" value={device.lastJitterMs === null || device.lastJitterMs === undefined ? "—" : device.lastJitterMs.toFixed(device.lastJitterMs < 10 ? 1 : 0)} unit="ms" points={jitter} format={(v) => `${v.toFixed(1)} ms`}
            note={device.lastJitterMs === null || device.lastJitterMs === undefined ? "Needs two replies in a burst" : "Variation between replies"} />
        </div>
        <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={device.id} title="Packet loss" eyebrow="PING" hours={hours} reloadKey={reloadKey} fixedMax={100} compact height={170}
          limit={{ value: lossLimit, label: `Alarm at ${lossLimit} %` }} series={[{ key: "loss", label: "Packet loss", metric: "lossPct", tone: "a" }]} format={percent} /></section>
        <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={device.id} title="Jitter" eyebrow="PING" hours={hours} reloadKey={reloadKey} compact height={170}
          series={[{ key: "jitter", label: "Jitter", metric: "jitterMs", tone: "a" }]} format={(v) => `${v.toFixed(v < 10 ? 1 : 0)} ms`} /></section>
      </>}
      {(hasDisk || device.pingEnabled || hottest || lit[0]) && <>
        {hasDisk ? <ArcMeter title="Storage" value={device.diskPct!} limit={limits.diskPct} caption={(device.storage?.length ?? 0) > 1 ? `Fullest disk: ${device.storage![0].name}` : "Flash / disk in use"} /> : <div />}
        {device.pingEnabled ? <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={device.id} title="Response time" eyebrow="PING" hours={hours} reloadKey={reloadKey} compact height={170} percentileLine
          series={[{ key: "rtt", label: "Response time", metric: "rttMs", tone: "a" }]} format={(v) => `${v.toFixed(v < 10 ? 1 : 0)} ms`} /></section>
          : hottest ? <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={device.id} title="Temperature (hottest sensor)" eyebrow="HEALTH" hours={hours} reloadKey={reloadKey} compact height={170}
            limit={{ value: limits.temperatureC, label: `Alarm at ${limits.temperatureC} °C` }} series={[{ key: "temp", label: "Temperature", metric: "temperatureC", tone: "a" }]} format={(v) => `${Math.round(v)} °C`} /></section>
          : <div />}
        <div className="nms-dash-side nms-dash-tiles">
          {lit[0] && <StatTile label="Lowest SFP light" value={lit[0].optics!.rxDbm!.toFixed(1)} unit="dBm" points={light} upIsBad={false} format={(v) => `${v.toFixed(2)} dB`}
            note={lit[0].alias ? `${lit[0].name} · ${lit[0].alias}` : lit[0].name}
            status={lit[0].optics!.rxDbm! <= limits.rxLowDbm ? { tone: "warn", label: `At or below ${limits.rxLowDbm} dBm` } : { tone: "ok", label: `Above ${limits.rxLowDbm} dBm` }} />}
          {lit[0] && onShowPort && <button type="button" className="text-action nms-dash-link" onClick={() => onShowPort(lit[0].id)}>Light graph for {lit[0].name}</button>}
        </div>
      </>}
    </div>
    {(device.storage?.length ?? 0) > 1 && <section className="nms-widget nms-disks" aria-label="Disks">
      <span className="eyebrow">DISKS</span>
      <div className="table-wrap"><table className="data-table"><thead><tr><th>Disk</th><th className="num">Size</th><th>In use</th></tr></thead>
        <tbody>{device.storage!.map((d) => <tr key={d.name}><td className="nms-mono">{d.name}</td><td className="num">{bytes(d.sizeBytes)}</td>
          <td className="nms-ipam-use"><span className="nms-ipam-bar" role="img" aria-label={`${d.usedPct} % used`}><span style={{ width: `${Math.min(100, d.usedPct)}%` }} className={d.usedPct >= limits.diskPct ? "bad" : d.usedPct >= limits.diskPct - 10 ? "warn" : ""} /></span><small>{d.usedPct} %</small></td></tr>)}</tbody></table></div>
    </section>}
    <DeviceAvailability deviceId={device.id} reloadKey={reloadKey} />
  </div>;
}

const bytes = (n: number) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

type AvailWindow = { key: string; hours: number; summary: { monitoredMs: number; unplannedMs: number; availabilityPct: number | null; outages: number; longestMs: number } };
type DeviceAvail = { windows: AvailWindow[]; outages: Array<{ id: string; from: string; to: string | null; minutes: number; detail: string | null }> };
const span = (ms: number) => duration(Math.round(ms / 1000));

/** Availability over 24 h, 7 and 30 days, and recent outages (docs/p12-noc.md N4). */
function DeviceAvailability({ deviceId, reloadKey }: { deviceId: string; reloadKey: number }) {
  const [data, setData] = useState<DeviceAvail | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    fetch(`/api/nms/devices/${deviceId}/availability`, { credentials: "include" })
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? "Unable to load."); if (alive) setData(d as DeviceAvail); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : "Unable to load."); });
    return () => { alive = false; };
  }, [deviceId, reloadKey]);
  return <section className="nms-widget nms-ifview-avail nms-dash-avail">
    <h3>Availability</h3>
    {!data ? <p className="nms-meter-caption">{error || "Loading…"}</p> : <>
      <div className="nms-ifview-avail-row">{data.windows.map((a) => {
        const pct = a.summary.availabilityPct;
        return <div key={a.key}>
          <span className="field-label">{a.hours === 24 ? "Last 24 hours" : a.hours === 168 ? "Last 7 days" : "Last 30 days"}</span>
          <strong className={pct === null ? "" : pct >= 99.9 ? "tone-ok-ink" : pct >= 99 ? "tone-warn-ink" : "tone-bad-ink"}>{pct === null ? "—" : `${pct.toFixed(pct === 100 ? 0 : 2)} %`}</strong>
          <small>{a.summary.outages ? `${a.summary.outages} outage${a.summary.outages > 1 ? "s" : ""} · ${span(a.summary.unplannedMs)} down · longest ${span(a.summary.longestMs)}` : "No outages"}{a.summary.monitoredMs < a.hours * 3_600_000 - 60_000 ? ` · monitored ${span(a.summary.monitoredMs)}` : ""}</small>
        </div>;
      })}</div>
      {data.outages.length > 0 && <ul className="nms-dash-outages">{data.outages.slice(0, 6).map((o) => <li key={o.id} className={o.to ? "" : "open"}>
        <strong>{new Date(o.from).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</strong>
        {o.to ? ` · down ${duration(o.minutes * 60)}` : ` · down for ${duration(o.minutes * 60)} so far`}{o.detail ? <small> — {o.detail}</small> : null}</li>)}</ul>}
    </>}
    <p className="nms-meter-caption nms-ifview-wrap">Down while a device-down alarm is open; planned maintenance is not counted. Same figures as the availability report.</p>
  </section>;
}
