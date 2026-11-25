"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { LoaderCircle, Maximize2, Table2, X, ZoomOut } from "lucide-react";

/**
 * Time-series charts for network monitoring (app/nms-workspace.tsx).
 *
 * - "overlay": up to two series on one axis (CPU and memory, response time).
 * - "mirror": traffic in above the baseline and out below it, on one shared
 *   scale (the usual network-graph layout; the two never hide each other).
 *
 * Marks follow the dataviz rules: 2px lines, ~10% area wash, solid hairline
 * grid, text in text colours, a legend plus direct labels, crosshair tooltip,
 * keyboard reading, a table view, and drag-to-zoom (mouse and pen) with reset.
 * Series colours are validated slots (blue / orange) set in globals.css.
 */

export type ChartSeries = { key: string; label: string; metric: string; tone: "a" | "b" };
type Point = { t: string; avg: number; min?: number; max: number };
type Stats = { last: number; avg: number; min?: number; max: number; p95: number } | null;
type SeriesData = { points: Point[]; stats: Stats; bucketSeconds: number; source?: "RAW" | "HOUR" | "DAY" };

const DEFAULT_H = 220;
const PAD = { top: 14, right: 52, bottom: 26, left: 62 };
const TIME_STEPS = [60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 2 * 86400, 7 * 86400, 14 * 86400, 30 * 86400, 61 * 86400].map((s) => s * 1000);

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: "include" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? "Unable to load the graph.");
  return data as T;
}

/** Query string for a range: 5 and 15 minutes go as minutes, the rest as whole hours (docs/p12-noc.md N1). */
export const rangeParam = (hours: number) => (hours < 1 ? `minutes=${Math.round(hours * 60)}` : `hours=${hours}`);
/** "5 min", "6 h", "7 days", "1 year". */
export const rangeLabel = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : h >= 8760 ? "1 year" : h >= 168 ? `${h / 24} days` : `${h} h`);

export function niceMax(value: number) {
  if (value <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const n = value / exp;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * exp;
}

export function TimeSeriesChart({ deviceId, interfaceId, title, eyebrow, series, format, hours, reloadKey, mode = "overlay", capacity = null, fixedMax, statsLabel, autoRange = false, lowIsBad = false, limit = null, percentileLine = false, compact = false, height = DEFAULT_H, expandable = true }: {
  deviceId: string;
  interfaceId?: string;
  title: string;
  eyebrow: string;
  series: ChartSeries[];
  format: (value: number) => string;
  hours: number;
  reloadKey: number;
  mode?: "overlay" | "mirror";
  /** Port speed (same unit as the values): drawn as a reference and used for utilisation. */
  capacity?: number | null;
  /** Fixed top of the scale (e.g. 100 for percentages). */
  fixedMax?: number;
  statsLabel?: string;
  /** Scale to the values (overlay mode), for readings that are not counted from zero, e.g. light in dBm. */
  autoRange?: boolean;
  /** Dips matter more than peaks (e.g. received light): show the lowest value instead of the peak. */
  lowIsBad?: boolean;
  /** Alarm limit: drawn as a dashed line with its label (dashboard graphs). */
  limit?: { value: number; label: string } | null;
  /** Draw the first series' 95th percentile as a dotted reference line. */
  percentileLine?: boolean;
  /** Dashboard widget: no statistics panel; min / average / max in a footer under the graph. */
  compact?: boolean;
  height?: number;
  /** Offer "Expand": the same graph large, with statistics and its own time range (docs/p12-noc.md N4). */
  expandable?: boolean;
}) {
  const H = height;
  const [expanded, setExpanded] = useState(false);
  const [data, setData] = useState<Record<string, SeriesData> | null>(null);
  const [error, setError] = useState("");
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  // Draw at the box's real pixel width so 10px labels render at 10px. The box only
  // exists once data has loaded, so it is tracked through a callback ref.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    if (!box) return;
    const update = () => setW(Math.max(300, Math.round(box.clientWidth)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);

  const metricsKey = series.map((s) => s.metric).join(",");
  useEffect(() => {
    let cancelled = false;
    const metrics = metricsKey.split(",");
    Promise.all(metrics.map((metric) => getJson<SeriesData>(`/api/nms/devices/${deviceId}/samples?metric=${metric}&${rangeParam(hours)}${interfaceId ? `&interfaceId=${interfaceId}` : ""}`)))
      .then((results) => { if (!cancelled) { setData(Object.fromEntries(metrics.map((m, i) => [m, results[i]]))); setError(""); } })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Unable to load the graph."); });
    return () => { cancelled = true; };
  }, [deviceId, interfaceId, hours, metricsKey, reloadKey]);
  useEffect(() => { setZoom(null); }, [hours, interfaceId]);

  const bucketMs = (data ? Object.values(data)[0]?.bucketSeconds ?? 60 : 60) * 1000;
  const source = (data ? Object.values(data)[0]?.source : undefined) ?? "RAW";
  const p95 = data?.[series[0]?.metric]?.stats?.p95 ?? null;
  const now = Date.now();
  const [start, end] = zoom ?? [now - hours * 3_600_000, now];
  const values = useMemo(() => Object.fromEntries(Object.entries(data ?? {}).map(([metric, d]) => [metric, new Map(d.points.map((p) => [new Date(p.t).getTime(), p.avg]))])), [data]);
  const allTimes = useMemo(() => {
    const set = new Set<number>();
    for (const d of Object.values(data ?? {})) for (const p of d.points) set.add(new Date(p.t).getTime());
    return [...set].sort((a, b) => a - b);
  }, [data]);
  const times = allTimes.filter((t) => t >= start - bucketMs && t <= end);
  const valueAt = (metric: string, t: number) => values[metric]?.get(t) ?? null;

  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const visibleMax = Math.max(0, ...times.flatMap((t) => series.map((s) => valueAt(s.metric, t) ?? 0)));
  const visible = times.flatMap((t) => series.map((s) => valueAt(s.metric, t))).filter((v): v is number => v !== null);
  // Auto range: whole steps of 5 around the readings, at least 10 wide.
  const minY = autoRange && visible.length ? Math.floor((Math.min(...visible) - 1) / 5) * 5 : 0;
  const maxY = autoRange && visible.length ? Math.max(minY + 10, Math.ceil((Math.max(...visible) + 1) / 5) * 5) : fixedMax ?? niceMax(Math.max(visibleMax * 1.1, visibleMax === 0 ? 1 : 0));
  const limitTop = limit && !autoRange && fixedMax === undefined ? niceMax(limit.value * 1.05) : 0;
  const span = Math.max(maxY, limitTop) - minY;
  const mid = PAD.top + plotH / 2;
  const x = (t: number) => PAD.left + ((t - start) / (end - start)) * plotW;
  const tAt = (px: number) => start + ((px - PAD.left) / plotW) * (end - start);
  // Mirror: first series rises from the middle, second hangs below it.
  const y = (v: number, index: number) => mode === "mirror"
    ? (index === 0 ? mid - (v / maxY) * (plotH / 2) : mid + (v / maxY) * (plotH / 2))
    : H - PAD.bottom - ((v - minY) / span) * plotH;
  const baseline = mode === "mirror" ? mid : H - PAD.bottom;
  const gap = bucketMs * 2.5;

  // Contiguous runs, so a gap in polling shows as a gap, not a straight line across it.
  const runs = (metric: string) => {
    const out: Array<Array<[number, number]>> = [];
    let current: Array<[number, number]> = [];
    let previous: number | null = null;
    for (const t of times) {
      const v = valueAt(metric, t);
      if (v === null || (previous !== null && t - previous > gap)) { if (current.length) out.push(current); current = []; }
      if (v !== null) { current.push([t, v]); previous = t; } else previous = null;
    }
    if (current.length) out.push(current);
    return out;
  };
  const shapes = series.map((s, index) => {
    const segments = runs(s.metric);
    const line = segments.map((seg) => seg.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v, index).toFixed(1)}`).join("")).join("");
    const area = segments.map((seg) => seg.length < 2 ? "" : `${seg.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v, index).toFixed(1)}`).join("")}L${x(seg[seg.length - 1][0]).toFixed(1)},${baseline.toFixed(1)}L${x(seg[0][0]).toFixed(1)},${baseline.toFixed(1)}Z`).join("");
    return { s, index, line, area };
  });

  // Time ticks at a round step that leaves ~110px per label.
  const step = TIME_STEPS.find((ms) => ((end - start) / ms) <= Math.max(2, Math.floor(plotW / 110))) ?? TIME_STEPS[TIME_STEPS.length - 1];
  const offset = new Date().getTimezoneOffset() * 60_000;
  const firstTick = Math.ceil((start - offset) / step) * step + offset;
  const xTicks: number[] = [];
  for (let t = firstTick; t <= end; t += step) xTicks.push(t);
  const longRange = end - start > 20 * 3_600_000;
  const veryLong = end - start > 4 * 86_400_000;
  const tickLabel = (t: number) => new Date(t).toLocaleString([], veryLong ? { day: "numeric", month: "short" } : longRange ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });
  const yTicks = mode === "mirror" ? [maxY, maxY / 2, 0] : [minY, minY + span / 2, minY + span];

  const active = hover !== null ? times[hover] ?? null : null;
  const nearestIndex = (t: number) => {
    let best = -1;
    for (let i = 0; i < times.length; i += 1) if (best < 0 || Math.abs(times[i] - t) < Math.abs(times[best] - t)) best = i;
    return best < 0 ? null : best;
  };
  const svgX = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    return rect ? ((clientX - rect.left) / rect.width) * W : 0;
  };
  const onDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "touch") return; // touch scrolls the page; zoom with the range control instead
    const px = Math.min(W - PAD.right, Math.max(PAD.left, svgX(e.clientX)));
    setDrag({ from: px, to: px });
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const px = svgX(e.clientX);
    if (drag) setDrag({ ...drag, to: Math.min(W - PAD.right, Math.max(PAD.left, px)) });
    setHover(nearestIndex(tAt(px)));
  };
  const onUp = () => {
    if (drag && Math.abs(drag.to - drag.from) > 12) {
      const [a, b] = [tAt(Math.min(drag.from, drag.to)), tAt(Math.max(drag.from, drag.to))];
      if (b - a >= 2 * 60_000) setZoom([a, b]);
    }
    setDrag(null);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (!times.length) return;
    if (e.key === "ArrowRight") { e.preventDefault(); setHover((h) => Math.min(times.length - 1, (h ?? -1) + 1)); }
    if (e.key === "ArrowLeft") { e.preventDefault(); setHover((h) => Math.max(0, (h ?? times.length) - 1)); }
    if (e.key === "Escape") { setHover(null); setZoom(null); }
  };

  // Direct labels at the latest visible point (nudged apart in overlay mode).
  const last = times.length ? times[times.length - 1] : null;
  const endLabels = last === null ? [] : shapes.map(({ s, index }) => ({ s, v: valueAt(s.metric, last), index })).filter((l) => l.v !== null).map((l) => ({ ...l, ly: y(l.v!, l.index) }));
  if (mode === "overlay" && endLabels.length === 2 && Math.abs(endLabels[0].ly - endLabels[1].ly) < 12) {
    const [hi, lo] = endLabels[0].ly < endLabels[1].ly ? [endLabels[0], endLabels[1]] : [endLabels[1], endLabels[0]];
    const m = (hi.ly + lo.ly) / 2; hi.ly = m - 6; lo.ly = m + 6;
  }
  const utilisation = (v: number | null) => (capacity && v !== null ? ` · ${((v / capacity) * 100).toFixed(v / capacity < 0.1 ? 1 : 0)} %` : "");
  const summary = series.map((s) => {
    const st = data?.[s.metric]?.stats;
    return st ? `${s.label}: now ${format(st.last)}, average ${format(st.avg)}, ${lowIsBad && st.min !== undefined ? `lowest ${format(st.min)}` : `peak ${format(st.max)}`}, 95th percentile ${format(st.p95)}` : `${s.label}: no data`;
  }).join("; ");

  return <div className="nms-chart">
    <div className="ops-panel-heading">
      <div><span className="eyebrow">{eyebrow}</span><h2>{title}</h2></div>
      <div className="nms-chart-controls">
        <span className="nms-legend">{series.map((s) => <span key={s.key}><i className={`nms-key nms-key-${s.tone}`} />{s.label}{mode === "mirror" ? (s === series[0] ? " ↑" : " ↓") : ""}</span>)}</span>
        {zoom && <button type="button" className="text-action ops-panel-link" onClick={() => setZoom(null)}><ZoomOut size={13} /> Reset zoom</button>}
        <button type="button" className="text-action ops-panel-link" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}><Table2 size={13} /> {showTable ? "Chart" : "Table"}</button>
        {expandable && <button type="button" className="text-action ops-panel-link" onClick={() => setExpanded(true)} title="Open this graph large, with its own time range"><Maximize2 size={13} /> Expand</button>}
      </div>
    </div>
    {expanded && <ExpandedChart onClose={() => setExpanded(false)} initialHours={hours} render={(h) => <TimeSeriesChart deviceId={deviceId} interfaceId={interfaceId} title={title} eyebrow={`${eyebrow} · ${rangeLabel(h)}`} series={series} format={format}
      hours={h} reloadKey={reloadKey} mode={mode} capacity={capacity} fixedMax={fixedMax} statsLabel={statsLabel} autoRange={autoRange} lowIsBad={lowIsBad} limit={limit} percentileLine={percentileLine}
      height={420} expandable={false} />} />}

    {!compact && data && series.some((s) => data[s.metric]?.stats) && <div className="nms-stats" aria-label={`${title} statistics`}>
      {series.map((s) => {
        const st = data[s.metric]?.stats;
        return <div key={s.key} className="nms-stats-row">
          <span className="nms-stats-name"><i className={`nms-key nms-key-${s.tone}`} />{s.label}</span>
          {st ? <>
            <span><small>Now</small><strong>{format(st.last)}</strong>{capacity ? <em>{utilisation(st.last).slice(3)}</em> : null}</span>
            <span><small>Average</small><strong>{format(st.avg)}</strong></span>
            {lowIsBad && st.min !== undefined
              ? <span><small>Lowest</small><strong>{format(st.min)}</strong></span>
              : <span><small>Peak</small><strong>{format(st.max)}</strong>{capacity ? <em>{utilisation(st.max).slice(3)}</em> : null}</span>}
            <span><small>95th percentile{source !== "RAW" ? " (approx.)" : ""}</small><strong>{format(st.p95)}</strong></span>
          </> : <span className="nms-stats-empty">No samples in this period</span>}
        </div>;
      })}
      <small className="nms-stats-note">{statsLabel ?? (hours >= 48 && hours % 24 === 0 ? `Last ${hours / 24} days` : `Last ${hours} h`)}{source === "HOUR" ? " · hourly averages" : source === "DAY" ? " · daily averages" : ""}{capacity ? ` · port speed ${format(capacity)}` : ""}</small>
    </div>}

    {error ? <div className="form-error" role="alert">{error}</div>
      : !data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>
      : !allTimes.length ? <div className="ops-empty">No history in this period yet. Points appear after each poll.</div>
      : showTable ? <div className="table-wrap nms-chart-table"><table className="data-table">
        <thead><tr><th>Time</th>{series.map((s) => <th key={s.key} className="num">{s.label}</th>)}</tr></thead>
        <tbody>{[...times].reverse().map((t) => <tr key={t}><td>{new Date(t).toLocaleString()}</td>{series.map((s) => { const v = valueAt(s.metric, t); return <td key={s.key} className="num">{v === null ? "—" : `${format(v)}${utilisation(v)}`}</td>; })}</tr>)}</tbody>
      </table></div>
      : <div className="nms-chart-box" ref={setBox}>
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0}
          aria-label={`${title}. ${summary}. Use the arrow keys to read each point; drag with a mouse to zoom; Escape resets.`}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => { setHover(null); }} onKeyDown={onKey} onBlur={() => setHover(null)}
          className={drag ? "dragging" : ""}>
          {yTicks.map((v) => <g key={`t${v}`}>
            <line className="nms-grid" x1={PAD.left} x2={W - PAD.right} y1={y(v, 0)} y2={y(v, 0)} />
            <text className="nms-axis" x={PAD.left - 6} y={y(v, 0)} textAnchor="end" dominantBaseline="middle">{format(v)}</text>
            {mode === "mirror" && v > 0 && <>
              <line className="nms-grid" x1={PAD.left} x2={W - PAD.right} y1={y(v, 1)} y2={y(v, 1)} />
              <text className="nms-axis" x={PAD.left - 6} y={y(v, 1)} textAnchor="end" dominantBaseline="middle">{format(v)}</text>
            </>}
          </g>)}
          {xTicks.map((t) => <g key={t}>
            <line className="nms-tick" x1={x(t)} x2={x(t)} y1={H - PAD.bottom} y2={H - PAD.bottom + 4} />
            <text className="nms-axis" x={x(t)} y={H - PAD.bottom + 16} textAnchor="middle">{tickLabel(t)}</text>
          </g>)}
          {mode === "mirror" && <>
            <text className="nms-axis nms-axis-side" x={PAD.left + 4} y={PAD.top + 9}>{series[0]?.label} ↑</text>
            <text className="nms-axis nms-axis-side" x={PAD.left + 4} y={H - PAD.bottom - 5}>{series[1]?.label} ↓</text>
          </>}
          {capacity !== null && capacity > 0 && capacity <= maxY && <g>
            {(mode === "mirror" ? [0, 1] : [0]).map((index) => <line key={index} className="nms-capacity" x1={PAD.left} x2={W - PAD.right} y1={y(capacity, index)} y2={y(capacity, index)} />)}
            <text className="nms-capacity-label" x={W - PAD.right} y={y(capacity, 0) - 4} textAnchor="end">Port speed {format(capacity)}</text>
          </g>}
          {limit && limit.value >= minY && limit.value <= minY + span && <g>
            <line className="nms-limit" x1={PAD.left} x2={W - PAD.right} y1={y(limit.value, 0)} y2={y(limit.value, 0)} />
            <text className="nms-ref-label" x={PAD.left + 4} y={y(limit.value, 0) - 4}>{limit.label}</text>
          </g>}
          {percentileLine && p95 !== null && <g>
            <line className="nms-p95" x1={PAD.left} x2={W - PAD.right} y1={y(p95, 0)} y2={y(p95, 0)} />
            <text className="nms-ref-label" x={W - PAD.right - 4} y={y(p95, 0) - 4} textAnchor="end">95th percentile {format(p95)}</text>
          </g>}
          {/* Area washes only where they cannot overlap: mirrored traffic or a single series. */}
          {(mode === "mirror" || series.length === 1) && shapes.map(({ s, area }) => <path key={`a${s.key}`} className={`nms-area nms-area-${s.tone}`} d={area} />)}
          <line className="nms-baseline" x1={PAD.left} x2={W - PAD.right} y1={baseline} y2={baseline} />
          {shapes.map(({ s, line }) => <path key={`l${s.key}`} className={`nms-line nms-line-${s.tone}`} d={line} />)}
          {endLabels.map((l) => <text key={l.s.key} className="nms-end-label" x={x(last!) + 6} y={l.ly} dominantBaseline="middle">{format(l.v!)}</text>)}
          {drag && Math.abs(drag.to - drag.from) > 2 && <rect className="nms-zoom-band" x={Math.min(drag.from, drag.to)} y={PAD.top} width={Math.abs(drag.to - drag.from)} height={plotH} />}
          {active !== null && !drag && <g>
            <line className="nms-crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={H - PAD.bottom} />
            {shapes.map(({ s, index }) => { const v = valueAt(s.metric, active); return v === null ? null : <circle key={s.key} className={`nms-dot nms-dot-${s.tone}`} cx={x(active)} cy={y(v, index)} r={4} />; })}
          </g>}
        </svg>
        {active !== null && !drag && <div className="nms-tooltip" style={{ left: `${Math.min(70, Math.max(2, (x(active) / W) * 100 - 6))}%` }} role="status">
          <span className="nms-tooltip-title">{new Date(active).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}{bucketMs > 60_000 ? ` · ${Math.round(bucketMs / 60_000)}-min average` : ""}</span>
          {series.map((s) => { const v = valueAt(s.metric, active); return <span key={s.key}><i className={`nms-key nms-key-${s.tone}`} />{s.label} <strong>{v === null ? "—" : format(v)}</strong>{utilisation(v)}</span>; })}
        </div>}
        {compact && data && <div className="nms-chart-footer">
          {series.map((s) => { const st = data[s.metric]?.stats; return <div key={s.key} className="nms-chart-footer-row">
            <span className="nms-chart-footer-name"><i className={`nms-key nms-key-${s.tone}`} />{s.label}</span>
            {st ? <><span><small>min</small>{format(st.min ?? st.avg)}</span><span><small>avg</small>{format(st.avg)}</span><span><small>max</small>{format(st.max)}</span></> : <span className="nms-sub">no data</span>}
          </div>; })}
        </div>}
        {!compact && <p className="nms-chart-hint">{zoom ? `Showing ${new Date(start).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}–${new Date(end).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. ` : ""}Drag across the graph to zoom.</p>}
      </div>}
  </div>;
}

/** A thin bar for "how full is this port": a single hue, a warning tint with a label above 85 %. */
export function UtilisationBar({ value, label }: { value: number | null; label?: string }) {
  if (value === null) return <span className="nms-util nms-util-empty">—</span>;
  const pct = Math.max(0, Math.min(100, value * 100));
  const high = pct >= 85;
  return <span className={`nms-util ${high ? "nms-util-high" : ""}`} title={label}>
    <span className="nms-util-track"><span className="nms-util-fill" style={{ width: `${Math.max(pct, pct > 0 ? 2 : 0)}%` }} /></span>
    <span className="nms-util-value">{high ? "⚠ " : ""}{pct < 10 ? pct.toFixed(1) : Math.round(pct)} %</span>
  </span>;
}

const EXPANDED_RANGES = [5 / 60, 15 / 60, 1, 6, 24, 48, 168, 720, 8760];

/** A graph on its own, large, with a time range of its own; Escape or the backdrop closes it. */
function ExpandedChart({ initialHours, render, onClose }: { initialHours: number; render: (hours: number) => React.ReactNode; onClose: () => void }) {
  const [hours, setHours] = useState(initialHours);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="nms-chart-modal" role="dialog" aria-modal="true" aria-label="Expanded graph" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="nms-chart-modal-box">
      <div className="nms-chart-modal-bar">
        <div className="nms-range" role="group" aria-label="Time range">{EXPANDED_RANGES.map((h) => <button key={h} type="button" className={`nms-chip ${hours === h ? "active" : ""}`} aria-pressed={hours === h} onClick={() => setHours(h)}>{rangeLabel(h)}</button>)}</div>
        <button ref={closeRef} type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
      </div>
      {render(hours)}
    </div>
  </div>;
}
