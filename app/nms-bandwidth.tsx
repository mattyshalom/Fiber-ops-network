"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Download, LoaderCircle, X } from "lucide-react";

/**
 * Bandwidth across ports and devices (docs/p7-nms.md §21): network total over
 * the ports marked "counts in total", ports ranked by 95th-percentile
 * utilisation, a ports × time heatmap, and a CSV export.
 *
 * Chart rules (dataviz): mirrored traffic on one axis (in up, out down) with a
 * crosshair; the heatmap is one hue, light to dark, with a legend and a hover
 * read-out; over-limit is shown with an icon and words, never colour alone.
 */

type Port = {
  id: string; deviceId: string; deviceName: string; name: string; alias: string | null; speedMbps: number; countsInTotal: boolean;
  p95Pct: number | null; avgPct: number | null; peakPct: number | null; p95InBps: number | null; p95OutBps: number | null;
  bytesIn: number; bytesOut: number; buckets: number; trend: Array<number | null>;
};
type Data = {
  hours: number; from: string; to: string; bucketSeconds: number; source: "RAW" | "HOUR"; limitPct: number;
  ports: Port[];
  total: { ports: number; points: Array<{ t: string; inBps: number; outBps: number; ports: number }>; peakInBps: number | null; peakOutBps: number | null; p95InBps: number | null; p95OutBps: number | null };
  heatmap: { columnSeconds: number; columns: string[]; rows: Array<{ portId: string; cells: Array<{ avg: number | null; peak: number | null }> }> };
};

const RANGES = [{ hours: 24, label: "24 h" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" }];
const SHOWN = 15;

export function formatRate(bps: number | null) {
  if (bps === null) return "—";
  const units = [["Tb/s", 1e12], ["Gb/s", 1e9], ["Mb/s", 1e6], ["kb/s", 1e3]] as const;
  for (const [unit, size] of units) if (bps >= size) return `${(bps / size).toFixed(bps / size < 10 ? 2 : 1)} ${unit}`;
  return `${Math.round(bps)} b/s`;
}
const formatBytes = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.round(b / 1e3)} kB`);
const pctText = (v: number | null) => (v === null ? "—" : `${v.toFixed(v < 10 ? 1 : 0)} %`);
const label = (p: Pick<Port, "deviceName" | "name" | "alias">) => `${p.deviceName} · ${p.name}${p.alias ? ` (${p.alias})` : ""}`;
/** Six steps of one hue; the last step starts at the alarm limit. */
const step = (v: number | null, limit: number) => (v === null ? -1 : v >= limit ? 5 : v >= 70 ? 4 : v >= 50 ? 3 : v >= 25 ? 2 : v >= 10 ? 1 : 0);

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(800);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(Math.max(300, Math.round(el.clientWidth)));
    update();
    const o = new ResizeObserver(update);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Network total, in above the line and out below, on one scale. */
export function TotalChart({ points, labels = ["In", "Out"] }: { points: Array<{ t: string; inBps: number; outBps: number; ports?: number }>; labels?: [string, string] }) {
  const [box, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 200; const PAD = { l: 64, r: 16, t: 12, b: 24 };
  const times = points.map((p) => new Date(p.t).getTime());
  const t0 = times[0]; const t1 = times[times.length - 1] || t0 + 1;
  const max = Math.max(1, ...points.map((p) => Math.max(p.inBps, p.outBps)));
  const mid = PAD.t + (H - PAD.t - PAD.b) / 2; const half = (H - PAD.t - PAD.b) / 2;
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0 || 1)) * (W - PAD.l - PAD.r);
  const yIn = (v: number) => mid - (v / max) * half;
  const yOut = (v: number) => mid + (v / max) * half;
  const path = (y: (v: number) => number, key: "inBps" | "outBps") => points.map((p, i) => `${i ? "L" : "M"}${x(times[i]).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");
  const area = (y: (v: number) => number, key: "inBps" | "outBps") => `${path(y, key)}L${x(t1).toFixed(1)},${mid}L${x(t0).toFixed(1)},${mid}Z`;
  const long = t1 - t0 > 2 * 86_400_000;
  const ticks = Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * i) / 4);
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    times.forEach((t, i) => { if (Math.abs(x(t) - px) < Math.abs(x(times[best]) - px)) best = i; });
    setHover(best);
  };
  const h = hover !== null ? points[hover] : null;
  return <div className="nms-bw-chart" ref={box}>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Network traffic: peak in ${formatRate(Math.max(...points.map((p) => p.inBps)))}, peak out ${formatRate(Math.max(...points.map((p) => p.outBps)))}`}
      onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      {[max, max / 2].map((v, i) => <g key={i}>
        <line className="nms-grid" x1={PAD.l} x2={W - PAD.r} y1={yIn(v)} y2={yIn(v)} /><text className="nms-axis" x={PAD.l - 6} y={yIn(v)} textAnchor="end" dominantBaseline="middle">{formatRate(v)}</text>
        <line className="nms-grid" x1={PAD.l} x2={W - PAD.r} y1={yOut(v)} y2={yOut(v)} /><text className="nms-axis" x={PAD.l - 6} y={yOut(v)} textAnchor="end" dominantBaseline="middle">{formatRate(v)}</text>
      </g>)}
      <path className="nms-area nms-area-a" d={area(yIn, "inBps")} />
      <path className="nms-area nms-area-b" d={area(yOut, "outBps")} />
      <line className="nms-baseline" x1={PAD.l} x2={W - PAD.r} y1={mid} y2={mid} />
      <path className="nms-line nms-line-a" d={path(yIn, "inBps")} />
      <path className="nms-line nms-line-b" d={path(yOut, "outBps")} />
      <text className="nms-axis nms-axis-side" x={PAD.l + 4} y={PAD.t + 9}>{labels[0]} ↑</text>
      <text className="nms-axis nms-axis-side" x={PAD.l + 4} y={H - PAD.b - 5}>{labels[1]} ↓</text>
      {ticks.map((t, i) => <text key={i} className="nms-axis" x={x(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>{new Date(t).toLocaleString([], long ? { day: "numeric", month: "short" } : { hour: "2-digit", minute: "2-digit" })}</text>)}
      {hover !== null && <g>
        <line className="nms-crosshair" x1={x(times[hover])} x2={x(times[hover])} y1={PAD.t} y2={H - PAD.b} />
        <circle className="nms-dot nms-dot-a" cx={x(times[hover])} cy={yIn(points[hover].inBps)} r={4} />
        <circle className="nms-dot nms-dot-b" cx={x(times[hover])} cy={yOut(points[hover].outBps)} r={4} />
      </g>}
    </svg>
    {h && <div className="nms-tooltip" style={{ left: `${Math.min(70, Math.max(2, (x(times[hover!]) / W) * 100 - 6))}%` }} role="status">
      <span className="nms-tooltip-title">{new Date(h.t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
      <span><i className="nms-key nms-key-a" />{labels[0]} <strong>{formatRate(h.inBps)}</strong></span>
      <span><i className="nms-key nms-key-b" />{labels[1]} <strong>{formatRate(h.outBps)}</strong></span>
      {h.ports !== undefined && <span className="nms-sub">{h.ports} port{h.ports === 1 ? "" : "s"} reporting</span>}
    </div>}
  </div>;
}

function Trend({ values }: { values: Array<number | null> }) {
  const present = values.filter((v): v is number => v !== null);
  if (present.length < 2) return <span className="nms-sub">—</span>;
  const top = Math.max(100 / 4, ...present);
  const W = 90; const H = 22;
  const d = values.map((v, i) => (v === null ? null : [(i / (values.length - 1)) * W, H - 2 - (v / top) * (H - 4)] as const))
    .reduce((acc, p, i, all) => (p ? `${acc}${!acc || !all[i - 1] ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}` : acc), "");
  return <svg className="nms-bw-trend" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden><path d={d} /></svg>;
}

function Heatmap({ data, ports }: { data: Data; ports: Port[] }) {
  const [hover, setHover] = useState<{ port: Port; col: number } | null>(null);
  const rows = new Map(data.heatmap.rows.map((r) => [r.portId, r.cells]));
  const cols = data.heatmap.columns.length;
  const colLabel = (i: number) => new Date(data.heatmap.columns[i]).toLocaleString([], data.hours <= 24 ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", ...(data.hours <= 168 ? { hour: "2-digit" } : {}) });
  const labelEvery = Math.ceil(cols / 8);
  const cell = hover ? rows.get(hover.port.id)?.[hover.col] : null;
  return <div className="nms-heat">
    <div className="nms-heat-grid" style={{ gridTemplateColumns: `minmax(140px, 220px) repeat(${cols}, minmax(6px, 1fr))` }} onPointerLeave={() => setHover(null)}>
      {ports.map((p) => <div key={p.id} className="nms-heat-row" style={{ display: "contents" }}>
        <span className="nms-heat-name" title={label(p)}>{p.deviceName} · {p.name}</span>
        {(rows.get(p.id) ?? []).map((c, i) => <span key={i} className={`nms-heat-cell heat-${step(c.avg, data.limitPct)}`} onPointerEnter={() => setHover({ port: p, col: i })} aria-hidden />)}
      </div>)}
      <span />
      {Array.from({ length: cols }, (_, i) => <span key={i} className="nms-heat-col">{i % labelEvery === 0 ? colLabel(i) : ""}</span>)}
    </div>
    <div className="nms-heat-foot">
      <span className="nms-heat-legend" aria-label="Colour scale">
        <span>Average utilisation</span>
        {["< 10 %", "10–25 %", "25–50 %", "50–70 %", `70–${data.limitPct} %`, `≥ ${data.limitPct} %`].map((t, i) => <span key={t} className="nms-heat-key"><i className={`heat-${i}`} />{t}</span>)}
        <span className="nms-heat-key"><i className="heat--1" />no data</span>
      </span>
      <span className="nms-heat-readout" role="status">{hover && cell ? `${label(hover.port)} · ${colLabel(hover.col)}: average ${pctText(cell.avg)}, busiest ${pctText(cell.peak)}` : "Point at a cell to read it."}</span>
    </div>
  </div>;
}

export function BandwidthPanel({ canOperate, onClose, onOpenPort }: { canOperate: boolean; onClose: () => void; onOpenPort: (deviceId: string, interfaceId: string) => void }) {
  const [hours, setHours] = useState(24);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError("");
    fetch(`/api/nms/bandwidth?hours=${hours}`, { credentials: "include" })
      .then(async (r) => { const d = await r.json(); if (!r.ok) throw new Error(d.error ?? "Unable to load bandwidth."); return d as Data; })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Unable to load bandwidth."); });
    return () => { cancelled = true; };
  }, [hours, reload]);

  const toggleTotal = async (p: Port) => {
    const r = await fetch(`/api/nms/interfaces/${p.id}`, { method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ countsInTotal: !p.countsInTotal }) });
    if (!r.ok) { setError((await r.json().catch(() => ({}))).error ?? "Unable to change the port."); return; }
    setReload((n) => n + 1);
  };

  const ports = data ? (showAll ? data.ports : data.ports.slice(0, SHOWN)) : [];
  const over = data ? data.ports.filter((p) => (p.p95Pct ?? 0) >= data.limitPct).length : 0;
  return <section className="panel ops-panel nms-bw" aria-label="Bandwidth">
    <div className="ops-panel-heading">
      <div><span className="eyebrow">BANDWIDTH · ALL DEVICES</span><h2>Utilisation across ports</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
    <div className="nms-report-controls">
      <div className="nms-range" role="group" aria-label="Period">
        {RANGES.map((r) => <button type="button" key={r.hours} className={`nms-chip ${hours === r.hours ? "active" : ""}`} aria-pressed={hours === r.hours} onClick={() => setHours(r.hours)}>{r.label}</button>)}
      </div>
      <a className="soft-button" href={`/api/nms/bandwidth?hours=${hours}&format=csv`} download><Download size={14} /> Download CSV</a>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!data && !error ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Adding up traffic…</div> : data && (!data.ports.length
      ? <div className="ops-empty">No ports keep history yet. Turn on history for uplinks on each device page, and they appear here.</div>
      : <>
        <div className="nms-bw-section">
          <h3>Network traffic</h3>
          {data.total.ports === 0 ? <p className="nms-hint">Mark your uplink and transit ports with <strong>Counts in total</strong> in the table below to see the network total. Ports between your own devices are left out, so traffic is not counted twice.</p>
            : !data.total.points.length ? <p className="nms-hint">No traffic recorded on the counted ports in this period yet.</p>
            : <>
              <dl className="nms-bw-figures">
                <div><dt>Peak in</dt><dd>{formatRate(data.total.peakInBps)}</dd></div>
                <div><dt>95th percentile in</dt><dd>{formatRate(data.total.p95InBps)}</dd></div>
                <div><dt>Peak out</dt><dd>{formatRate(data.total.peakOutBps)}</dd></div>
                <div><dt>95th percentile out</dt><dd>{formatRate(data.total.p95OutBps)}</dd></div>
                <div><dt>Ports counted</dt><dd>{data.total.ports}</dd></div>
              </dl>
              <TotalChart points={data.total.points} />
            </>}
        </div>

        <div className="nms-bw-section">
          <h3>Busiest ports, by 95th percentile {over > 0 && <span className="nms-bw-over"><AlertTriangle size={12} aria-hidden /> {over} at or over {data.limitPct} %</span>}</h3>
          <div className="table-wrap"><table className="data-table nms-bw-table">
            <thead><tr><th>#</th><th>Port</th><th className="num">Speed</th><th>95th percentile</th><th className="num">Average</th><th className="num">Peak</th><th>Trend</th><th className="num">Data in / out</th><th>Counts in total</th></tr></thead>
            <tbody>{ports.map((p, i) => {
              const hot = (p.p95Pct ?? 0) >= data.limitPct;
              return <tr key={p.id}>
                <td className="num">{i + 1}</td>
                <td><button type="button" className="text-action" onClick={() => onOpenPort(p.deviceId, p.id)}>{p.deviceName} · {p.name}</button>{p.alias && <small className="nms-sub">{p.alias}</small>}</td>
                <td className="num">{p.speedMbps >= 1000 ? `${p.speedMbps / 1000} Gb/s` : `${p.speedMbps} Mb/s`}</td>
                <td><span className={`nms-bw-p95 ${hot ? "hot" : ""}`}>
                  <span className="nms-util-track"><span className="nms-util-fill" style={{ width: `${Math.min(100, p.p95Pct ?? 0)}%` }} /></span>
                  <strong>{pctText(p.p95Pct)}</strong>{hot && <small><AlertTriangle size={11} aria-hidden /> over limit</small>}
                </span></td>
                <td className="num">{pctText(p.avgPct)}</td>
                <td className="num">{pctText(p.peakPct)}</td>
                <td><Trend values={p.trend} /></td>
                <td className="num">{formatBytes(p.bytesIn)} / {formatBytes(p.bytesOut)}</td>
                <td>{canOperate ? <label className="nms-switch"><input type="checkbox" checked={p.countsInTotal} onChange={() => void toggleTotal(p)} aria-label={`Count ${p.name} on ${p.deviceName} in the network total`} /> <span>{p.countsInTotal ? "Yes" : "No"}</span></label> : <span>{p.countsInTotal ? "Yes" : "No"}</span>}</td>
              </tr>;
            })}</tbody>
          </table></div>
          {data.ports.length > SHOWN && <button type="button" className="text-action" onClick={() => setShowAll((v) => !v)}>{showAll ? `Show the top ${SHOWN}` : `Show all ${data.ports.length} ports`}</button>}
        </div>

        <div className="nms-bw-section">
          <h3>When ports are busy</h3>
          <Heatmap data={data} ports={ports} />
        </div>
        <p className="nms-hint">{data.source === "RAW" ? "Utilisation is the busier direction as a share of port speed, averaged over 5 minutes." : "Utilisation is the busier direction as a share of port speed, from hourly averages, so short peaks are smoothed."} Only ports that keep history are included.</p>
      </>)}
  </section>;
}
