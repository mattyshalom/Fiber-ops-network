"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from "react";
import { AlertTriangle, Braces, CalendarClock, CircleHelp, Download, Home, LoaderCircle, Map as MapIcon, RotateCcw, Save, Table2, TrendingUp, Users, Wallet } from "lucide-react";

/** Response of GET/PUT /api/p5/reports/roi/:projectId (lib/p5/roi.ts RoiReport + project info). */
type Assumptions = {
  homesPassedOverride: number | null;
  takeUpPct: number;
  rampMonths: number;
  arpuPerMonth: number;
  horizonMonths: number;
  contingencyPct: number;
  costPerKm: number;
};
type Layer = { key: string; label: string; amount: number; cumulative: number };
type Report = {
  project: { id: string; code: string; name: string };
  boq: { version: number; empty: boolean } | null;
  assumptions: Assumptions;
  currency: string;
  homesPassed: { value: number; source: "OVERRIDE" | "FAT_PORTS"; fats: { total: number; withCapacity: number; fromPortRecords: number; withoutPorts: number } };
  subscribersAtFullTakeUp: number;
  monthlyRevenueAtFullTakeUp: number;
  totalRevenue: number;
  costSource: "BOQ" | "ESTIMATE";
  totalCost: number;
  netRoi: number;
  paybackMonths: number | null;
  paybackYears: number | null;
  waterfall: Layer[];
  cumulativeByYear: Array<{ month: number; revenue: number }>;
  cumulativeByMonth: number[];
  notes: string[];
};
type Project = { id: string; code: string; name: string };

const COST_KEYS = ["cables", "equipment", "labor", "permits", "construction", "contingency"];
/** Colour slot per cost category (fixed, never by rank). "construction" only appears without a BOQ, i.e. never beside "cables", so it shares slot 0. */
const COST_SLOT: Record<string, number> = { cables: 0, construction: 0, equipment: 1, labor: 2, permits: 3, contingency: 4 };

export function SalesForecastWorkspace({ projects, onOpenMap }: { projects: Project[]; onOpenMap: () => void }) {
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [report, setReport] = useState<Report | null>(null);
  const [draft, setDraft] = useState<Record<keyof Assumptions, string> | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [enabled, setEnabled] = useState(true);

  const apply = useCallback((data: Report) => {
    setReport(data);
    const a = data.assumptions;
    setDraft({
      homesPassedOverride: a.homesPassedOverride === null ? "" : String(a.homesPassedOverride),
      takeUpPct: String(a.takeUpPct), rampMonths: String(a.rampMonths), arpuPerMonth: String(a.arpuPerMonth),
      horizonMonths: String(a.horizonMonths), contingencyPct: String(a.contingencyPct), costPerKm: String(a.costPerKm),
    });
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    setLoading(true);
    setError("");
    fetch(`/api/p5/reports/roi/${projectId}`, { credentials: "include" })
      .then(async (r) => {
        if (r.status === 404 && active) { const d = await r.json().catch(() => ({})); if (/not enabled/i.test(d.error ?? "")) setEnabled(false); else setError(d.error ?? "Project not found."); return; }
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Unable to load the ROI forecast.");
        if (active) apply(d);
      })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Unable to load the ROI forecast."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, apply]);

  async function save(event: FormEvent<HTMLFormElement> | null, values?: Record<string, unknown>) {
    event?.preventDefault();
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      const body = values ?? {
        homesPassedOverride: draft.homesPassedOverride.trim() === "" ? null : Number(draft.homesPassedOverride),
        takeUpPct: Number(draft.takeUpPct), rampMonths: Number(draft.rampMonths), arpuPerMonth: Number(draft.arpuPerMonth),
        horizonMonths: Number(draft.horizonMonths), contingencyPct: Number(draft.contingencyPct), costPerKm: Number(draft.costPerKm),
      };
      const response = await fetch(`/api/p5/reports/roi/${projectId}`, { method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Unable to save the assumptions.");
      apply(data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save the assumptions.");
    } finally {
      setSaving(false);
    }
  }

  const money = useMemo(() => moneyFormatters(report?.currency ?? "NGN"), [report?.currency]);

  return <div className="operations-overview roi-forecast">
    <div className="section-heading">
      <div>
        <span className="eyebrow">ROI FORECAST</span>
        <h1>Sales forecast</h1>
        <p>Projected take-up and revenue against the project&apos;s build cost, and when it pays back.</p>
      </div>
      {report && <div className="health-actions">
        <a className="soft-button" href={`/api/p5/reports/roi/${report.project.id}?format=csv`}><Download size={14} /> CSV</a>
        <a className="soft-button" href={`/api/p5/reports/roi/${report.project.id}?format=kmz`}><MapIcon size={14} /> KMZ</a>
        <a className="soft-button" href={`/api/p5/reports/roi/${report.project.id}`} target="_blank" rel="noreferrer"><Braces size={14} /> JSON</a>
      </div>}
    </div>

    {!enabled ? <div className="panel ops-empty">ROI forecasts are not enabled for this deployment (P5_ROI_REPORTS_ENABLED).</div>
      : !projects.length ? <div className="panel ops-empty">Create a project to forecast its return.</div>
      : <>
        <div className="roi-filter-row">
          <label className="field-label" htmlFor="roi-project">Project</label>
          <select id="roi-project" className="select-input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
          </select>
        </div>
        {error && <div className="error-banner ops-message" role="alert"><AlertTriangle size={15} />{error}</div>}

        {loading && !report ? <div className="panel ops-loading"><LoaderCircle size={17} className="spin" /> Calculating…</div> : report && draft && <div className={loading ? "roi-refreshing" : ""}>
          <section className="ops-stat-grid roi-stat-grid" aria-label="Forecast summary">
            <Tile icon={Home} label="Homes passed" value={report.homesPassed.value.toLocaleString()} detail={report.homesPassed.source === "OVERRIDE" ? "Planner figure" : `${report.homesPassed.fats.total} FAT${report.homesPassed.fats.total === 1 ? "" : "s"} · port capacity`} />
            <Tile icon={Users} label="Subscribers" value={report.subscribersAtFullTakeUp.toLocaleString()} detail={`${report.assumptions.takeUpPct}% take-up${report.assumptions.rampMonths ? ` over ${report.assumptions.rampMonths} mo` : ""}`} />
            <Tile icon={TrendingUp} label={`Revenue · ${report.assumptions.horizonMonths} mo`} value={money.compact(report.totalRevenue)} detail={`${money.compact(report.monthlyRevenueAtFullTakeUp)}/mo at full take-up`} />
            <Tile icon={Wallet} label="Total cost" value={money.compact(report.totalCost)} detail={report.costSource === "BOQ" ? `BOQ v${report.boq?.version} + ${report.assumptions.contingencyPct}% contingency` : "Estimated from cable length"} />
            <Tile icon={TrendingUp} label="Net return" value={money.compact(report.netRoi)} detail="Revenue − total cost" tone={report.netRoi < 0 ? "negative" : undefined} />
            <Tile icon={CalendarClock} label="Payback" value={report.paybackYears === null ? "—" : `${report.paybackYears} yr`} detail={report.paybackMonths === null ? "Not within the horizon" : `Month ${report.paybackMonths}`} />
          </section>

          <div className="roi-main-grid">
            <section className="panel ops-panel" aria-label="Cumulative revenue against total cost">
              <RevenueChart report={report} money={money} />
            </section>
            <section className="panel ops-panel" aria-label="Forecast assumptions">
              <div className="ops-panel-heading"><div><span className="eyebrow">INPUTS</span><h2>Assumptions</h2></div></div>
              <form className="roi-form" onSubmit={(e) => void save(e)}>
                <NumberField id="homes" label="Homes passed (surveyed)" hint={`Blank = FAT port capacity (${report.homesPassed.source === "FAT_PORTS" ? report.homesPassed.value.toLocaleString() : "recalculated"})`} value={draft.homesPassedOverride} onChange={(v) => setDraft({ ...draft, homesPassedOverride: v })} min={0} step={1} allowBlank />
                <NumberField id="takeup" label="Take-up (%)" value={draft.takeUpPct} onChange={(v) => setDraft({ ...draft, takeUpPct: v })} min={0} max={100} step={0.5} />
                <NumberField id="ramp" label="Take-up ramp (months)" hint="0 = all subscribers from month 1" value={draft.rampMonths} onChange={(v) => setDraft({ ...draft, rampMonths: v })} min={0} max={120} step={1} />
                <NumberField id="arpu" label={`ARPU (${report.currency}/month)`} value={draft.arpuPerMonth} onChange={(v) => setDraft({ ...draft, arpuPerMonth: v })} min={0} step={100} />
                <NumberField id="horizon" label="Horizon (months)" value={draft.horizonMonths} onChange={(v) => setDraft({ ...draft, horizonMonths: v })} min={1} max={240} step={1} />
                <NumberField id="contingency" label="Contingency (%)" value={draft.contingencyPct} onChange={(v) => setDraft({ ...draft, contingencyPct: v })} min={0} max={100} step={1} />
                <NumberField id="perkm" label={`Cost per km (${report.currency})`} hint={report.costSource === "BOQ" ? "Not used: costs come from the BOQ" : "Used because there is no BOQ with costs"} value={draft.costPerKm} onChange={(v) => setDraft({ ...draft, costPerKm: v })} min={0} step={100000} />
                <div className="roi-form-actions">
                  <button type="submit" className="primary-button" disabled={saving}>{saving ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />} Save &amp; recalculate</button>
                  <button type="button" className="soft-button" disabled={saving} onClick={() => void save(null, {})}><RotateCcw size={14} /> Defaults</button>
                </div>
              </form>
            </section>
          </div>

          <section className="panel ops-panel" aria-label="Cost and return breakdown">
            <CostBreakdown report={report} money={money} />
          </section>

          <section className="panel roi-notes" aria-label="How this was calculated">
            {report.notes.map((n) => <p key={n}><CircleHelp size={13} />{n}</p>)}
            <button type="button" className="text-action" onClick={onOpenMap}>View the network on the map</button>
          </section>
        </div>}
      </>}
  </div>;
}

function Tile({ icon: Icon, label, value, detail, tone }: { icon: typeof Home; label: string; value: string; detail: string; tone?: "negative" }) {
  return <article className={`panel ops-stat-card ${tone === "negative" ? "roi-negative" : ""}`}>
    <span className="ops-stat-icon ops-tone-blue"><Icon size={16} /></span>
    <span className="ops-stat-label">{label}</span>
    <strong>{value}</strong>
    <small>{detail}</small>
  </article>;
}

function NumberField({ id, label, hint, value, onChange, min, max, step, allowBlank }: { id: string; label: string; hint?: string; value: string; onChange: (v: string) => void; min?: number; max?: number; step?: number; allowBlank?: boolean }) {
  return <label className="roi-field" htmlFor={`roi-${id}`}>
    <span className="field-label">{label}</span>
    <input id={`roi-${id}`} className="text-input" type="number" inputMode="decimal" value={value} min={min} max={max} step={step} required={!allowBlank} placeholder={allowBlank ? "From FAT ports" : undefined} onChange={(e) => onChange(e.target.value)} />
    {hint && <small>{hint}</small>}
  </label>;
}

// ---------------------------------------------------------------------------
// Cumulative revenue vs total cost — one series, a reference line, payback dot.
// ---------------------------------------------------------------------------

type Money = ReturnType<typeof moneyFormatters>;
const H = 260, PAD = { top: 14, right: 16, bottom: 30, left: 56 };

function RevenueChart({ report, money }: { report: Report; money: Money }) {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  // Draw at the container's real pixel width so 10px labels render at 10px on phones too.
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const update = () => setW(Math.max(300, Math.round(el.clientWidth)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const series = report.cumulativeByMonth;
  const months = series.length;
  const maxY = niceMax(Math.max(report.totalCost, series[months - 1] ?? 0, 1));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxY);
  const x = (month: number) => PAD.left + ((month) / Math.max(months, 1)) * (W - PAD.left - PAD.right);
  const y = (value: number) => H - PAD.bottom - (value / maxY) * (H - PAD.top - PAD.bottom);
  const points = [[0, 0], ...series.map((v, i) => [i + 1, v])] as Array<[number, number]>;
  const line = points.map(([m, v], i) => `${i ? "L" : "M"}${x(m).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const area = `${line}L${x(months).toFixed(1)},${y(0).toFixed(1)}L${x(0).toFixed(1)},${y(0).toFixed(1)}Z`;
  // Fewer year ticks when narrow, so labels never touch.
  const yearStep = 12 * Math.max(1, Math.ceil((months / 12) / Math.max(1, Math.floor((W - PAD.left - PAD.right) / 48))));
  const yearTicks = Array.from({ length: Math.floor(months / yearStep) + 1 }, (_, i) => i * yearStep).filter((m) => m <= months);
  const payback = report.paybackMonths;
  const active = hover ?? null;

  const monthAt = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const svgX = ((clientX - rect.left) / rect.width) * W;
    return Math.min(months, Math.max(1, Math.round(((svgX - PAD.left) / (W - PAD.left - PAD.right)) * months)));
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => setHover(monthAt(e.clientX));
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowRight") { e.preventDefault(); setHover((h) => Math.min(months, (h ?? 0) + 1)); }
    if (e.key === "ArrowLeft") { e.preventDefault(); setHover((h) => Math.max(1, (h ?? 2) - 1)); }
    if (e.key === "Home") setHover(1);
    if (e.key === "End") setHover(months);
    if (e.key === "Escape") setHover(null);
  };
  const tooltipLeftPct = active ? (x(active) / W) * 100 : 0;

  return <>
    <div className="ops-panel-heading">
      <div><span className="eyebrow">PAYBACK</span><h2>Cumulative revenue against total cost</h2></div>
      <button type="button" className="text-action ops-panel-link" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}><Table2 size={13} /> {showTable ? "Chart" : "Table"}</button>
    </div>
    {showTable ? <div className="table-wrap"><table className="data-table roi-table">
      <thead><tr><th>Month</th><th className="num">Cumulative revenue</th><th className="num">Total cost</th><th className="num">Position</th></tr></thead>
      <tbody>{report.cumulativeByYear.map((row) => <tr key={row.month}><td>{row.month}</td><td className="num">{money.full(row.revenue)}</td><td className="num">{money.full(report.totalCost)}</td><td className="num">{money.full(row.revenue - report.totalCost)}</td></tr>)}</tbody>
    </table></div> : <div className="roi-chart" ref={boxRef}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0}
        aria-label={`Cumulative revenue reaches ${money.full(report.totalRevenue)} by month ${months}; total cost is ${money.full(report.totalCost)}; ${payback === null ? "it does not pay back within the horizon" : `it pays back in month ${payback}`}. Use the arrow keys to read each month.`}
        onPointerMove={onMove} onPointerLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}>
        {ticks.map((t) => <g key={t}>
          <line className="roi-grid" x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
          <text className="roi-axis" x={PAD.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle">{money.axis(t)}</text>
        </g>)}
        {yearTicks.map((m) => <text key={m} className="roi-axis" x={x(m)} y={H - PAD.bottom + 16} textAnchor="middle">{m === 0 ? "0" : `${m / 12} yr`}</text>)}
        <line className="roi-baseline" x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} />
        <path className="roi-area" d={area} />
        <path className="roi-line" d={line} />
        <line className="roi-cost-line" x1={PAD.left} x2={W - PAD.right} y1={y(report.totalCost)} y2={y(report.totalCost)} />
        <text className="roi-cost-label" x={W - PAD.right} y={y(report.totalCost) - 6} textAnchor="end">Total cost {money.compact(report.totalCost)}</text>
        {payback !== null && payback > 0 && <g>
          <circle className="roi-payback-dot" cx={x(payback)} cy={y(series[payback - 1])} r={5} />
          {/* Above the point, clear of the x-axis labels; late paybacks label to the left and one row higher, clear of the total-cost label. */}
          <text className="roi-payback-label" x={x(payback) > W * 0.6 ? x(payback) - 9 : x(payback) + 9} y={y(series[payback - 1]) - (x(payback) > W * 0.6 ? 22 : 10)} textAnchor={x(payback) > W * 0.6 ? "end" : "start"}>Pays back · month {payback}</text>
        </g>}
        <text className="roi-end-label" x={x(months) - 4} y={y(series[months - 1] ?? 0) - 8} textAnchor="end">{money.compact(series[months - 1] ?? 0)}</text>
        {active && <g>
          <line className="roi-crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={H - PAD.bottom} />
          <circle className="roi-hover-dot" cx={x(active)} cy={y(series[active - 1])} r={4} />
        </g>}
      </svg>
      {active && <div className="roi-tooltip" style={{ left: `${Math.min(78, Math.max(4, tooltipLeftPct))}%` }} role="status">
        <span className="roi-tooltip-title">Month {active}{active % 12 === 0 ? ` · year ${active / 12}` : ""}</span>
        <span><strong>{money.full(series[active - 1])}</strong><i className="roi-key-line" /> cumulative revenue</span>
        <span><strong>{money.full(series[active - 1] - report.totalCost)}</strong> {series[active - 1] >= report.totalCost ? "ahead of" : "short of"} cost</span>
      </div>}
    </div>}
  </>;
}

function niceMax(value: number) {
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const n = value / exp;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * exp;
}

// ---------------------------------------------------------------------------
// Cost split (thin segmented bar + table that doubles as the waterfall)
// ---------------------------------------------------------------------------

function CostBreakdown({ report, money }: { report: Report; money: Money }) {
  const costs = report.waterfall.filter((l) => COST_KEYS.includes(l.key)).map((l) => ({ ...l, amount: Math.abs(l.amount) }));
  const total = costs.reduce((s, l) => s + l.amount, 0);
  const visible = costs.filter((l) => l.amount > 0);
  return <>
    <div className="ops-panel-heading"><div><span className="eyebrow">BREAKDOWN</span><h2>Where the money goes</h2></div></div>
    {total > 0 && <div className="roi-segbar" role="img" aria-label={`Total cost ${money.full(total)}: ${visible.map((l) => `${l.label} ${money.full(l.amount)} (${pct(l.amount, total)})`).join(", ")}`}>
      {visible.map((l) => <span key={l.key} className={`roi-seg roi-c-${COST_SLOT[l.key]}`} style={{ flexGrow: l.amount }} title={`${l.label}: ${money.full(l.amount)} (${pct(l.amount, total)})`} />)}
    </div>}
    <div className="table-wrap">
      <table className="data-table roi-table">
        <thead><tr><th>Line</th><th className="num">Amount</th><th className="num">Share of cost</th><th className="num">Running total</th></tr></thead>
        <tbody>
          {report.waterfall.map((l) => {
            const isCost = COST_KEYS.includes(l.key);
            return <tr key={l.key} className={l.key === "net" ? "roi-net-row" : ""}>
              <td><span className="roi-line-label">{isCost && <i className={`roi-swatch roi-c-${COST_SLOT[l.key]}`} aria-hidden="true" />}<span>{l.label}</span></span></td>
              <td className="num">{money.full(l.amount)}</td>
              <td className="num">{isCost && total > 0 ? pct(Math.abs(l.amount), total) : ""}</td>
              <td className="num">{l.key === "net" ? "" : money.full(l.cumulative)}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  </>;
}

const pct = (part: number, whole: number) => `${Math.round((part / whole) * 1000) / 10}%`;

function moneyFormatters(currency: string) {
  const make = (options: Intl.NumberFormatOptions) => {
    try { return new Intl.NumberFormat("en-NG", { style: "currency", currency, ...options }); }
    catch { return new Intl.NumberFormat("en-NG", options); }
  };
  const full = make({ maximumFractionDigits: 0 });
  const compact = make({ notation: "compact", maximumFractionDigits: 1 });
  const axis = make({ notation: "compact", maximumFractionDigits: 0 });
  return { full: (v: number) => full.format(v), compact: (v: number) => compact.format(v), axis: (v: number) => axis.format(v) };
}
