import type { UsagePoint, UsageStats } from "@/lib/nms/customer-usage";

/**
 * Customer-facing usage pieces (share-link page and monthly statement). Rendered
 * on the server, no scripts. They show the customer's own traffic only: never
 * device names, addresses or other customers.
 */

export function rate(bps: number | null) {
  if (bps === null) return "—";
  for (const [unit, size] of [["Gb/s", 1e9], ["Mb/s", 1e6], ["kb/s", 1e3]] as const) if (bps >= size) return `${(bps / size).toFixed(bps / size < 10 ? 2 : 1)} ${unit}`;
  return `${Math.round(bps)} b/s`;
}
export function volume(bytes: number) {
  return bytes >= 1e12 ? `${(bytes / 1e12).toFixed(2)} TB` : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(0)} MB` : `${Math.round(bytes / 1e3)} kB`;
}

/** Download above the line, upload below, one scale; times in the given zone. */
export function UsageChart({ points, timeZone, title = "Download and upload" }: { points: UsagePoint[]; timeZone: string; title?: string }) {
  const W = 920; const H = 260; const P = { l: 70, r: 16, t: 16, b: 28 };
  if (points.length < 2) return <p className="usage-empty">Not enough readings in this period yet. Usage appears a few minutes after the service is connected.</p>;
  const times = points.map((p) => new Date(p.t).getTime());
  const t0 = times[0]; const t1 = times[times.length - 1];
  const max = Math.max(1, ...points.map((p) => Math.max(p.downBps, p.upBps)));
  const mid = P.t + (H - P.t - P.b) / 2; const half = (H - P.t - P.b) / 2;
  const x = (t: number) => P.l + ((t - t0) / (t1 - t0 || 1)) * (W - P.l - P.r);
  const yd = (v: number) => mid - (v / max) * half;
  const yu = (v: number) => mid + (v / max) * half;
  const line = (y: (v: number) => number, k: "downBps" | "upBps") => points.map((p, i) => `${i ? "L" : "M"}${x(times[i]).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
  const area = (y: (v: number) => number, k: "downBps" | "upBps") => `${line(y, k)}L${x(t1).toFixed(1)},${mid}L${x(t0).toFixed(1)},${mid}Z`;
  const span = t1 - t0;
  const fmt = new Intl.DateTimeFormat("en-GB", span > 2 * 86_400_000 ? { day: "numeric", month: "short", timeZone } : { hour: "2-digit", minute: "2-digit", timeZone });
  const ticks = Array.from({ length: 6 }, (_, i) => t0 + (span * i) / 5);
  return <figure className="usage-chart">
    <figcaption>{title} <span><i className="usage-key down" /> Download <i className="usage-key up" /> Upload</span></figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}: highest download ${rate(Math.max(...points.map((p) => p.downBps)))}, highest upload ${rate(Math.max(...points.map((p) => p.upBps)))}`}>
      {[max, max / 2].map((v, i) => <g key={i}>
        <line className="usage-grid" x1={P.l} x2={W - P.r} y1={yd(v)} y2={yd(v)} /><text className="usage-axis" x={P.l - 6} y={yd(v)} textAnchor="end" dominantBaseline="middle">{rate(v)}</text>
        <line className="usage-grid" x1={P.l} x2={W - P.r} y1={yu(v)} y2={yu(v)} /><text className="usage-axis" x={P.l - 6} y={yu(v)} textAnchor="end" dominantBaseline="middle">{rate(v)}</text>
      </g>)}
      <path className="usage-area down" d={area(yd, "downBps")} />
      <path className="usage-area up" d={area(yu, "upBps")} />
      <line className="usage-base" x1={P.l} x2={W - P.r} y1={mid} y2={mid} />
      <path className="usage-line down" d={line(yd, "downBps")} />
      <path className="usage-line up" d={line(yu, "upBps")} />
      <text className="usage-axis" x={P.l + 4} y={P.t + 10}>Download ↓</text>
      <text className="usage-axis" x={P.l + 4} y={H - P.b - 6}>Upload ↑</text>
      {ticks.map((t, i) => <text key={i} className="usage-axis" x={x(t)} y={H - 8} textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>{fmt.format(new Date(t))}</text>)}
    </svg>
  </figure>;
}

export function UsageFigures({ stats, capacityBps }: { stats: UsageStats; capacityBps: number }) {
  const rows: Array<[string, string, string]> = [
    ["Now", rate(stats.nowDownBps), rate(stats.nowUpBps)],
    ["Average", rate(stats.avgDownBps), rate(stats.avgUpBps)],
    ["95th percentile", rate(stats.p95DownBps), rate(stats.p95UpBps)],
    ["Highest", rate(stats.peakDownBps), rate(stats.peakUpBps)],
    ["Data used", volume(stats.bytesDown), volume(stats.bytesUp)],
  ];
  return <div className="usage-figures">
    <div className="usage-tiles">
      <div><span>Downloaded</span><strong>{volume(stats.bytesDown)}</strong></div>
      <div><span>Uploaded</span><strong>{volume(stats.bytesUp)}</strong></div>
      <div><span>95th percentile</span><strong>{rate(stats.p95DownBps)}</strong><small>download</small></div>
      {capacityBps > 0 && <div><span>Connection speed</span><strong>{rate(capacityBps)}</strong>{stats.p95UtilPct !== null && <small>{stats.p95UtilPct} % used at the 95th percentile</small>}</div>}
    </div>
    <table className="usage-table">
      <thead><tr><th /><th>Download</th><th>Upload</th></tr></thead>
      <tbody>{rows.map(([label, d, u]) => <tr key={label}><th scope="row">{label}</th><td>{d}</td><td>{u}</td></tr>)}</tbody>
    </table>
  </div>;
}

export function DailyTable({ days }: { days: Array<{ day: string; bytesDown: number; bytesUp: number; peakDownBps: number; peakUpBps: number }> }) {
  if (!days.length) return null;
  const fmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return <table className="usage-table usage-daily">
    <thead><tr><th>Day</th><th>Downloaded</th><th>Uploaded</th><th>Highest download</th><th>Highest upload</th></tr></thead>
    <tbody>{days.map((d) => <tr key={d.day}><th scope="row">{fmt.format(new Date(`${d.day}T12:00:00Z`))}</th><td>{volume(d.bytesDown)}</td><td>{volume(d.bytesUp)}</td><td>{rate(d.peakDownBps)}</td><td>{rate(d.peakUpBps)}</td></tr>)}</tbody>
  </table>;
}
