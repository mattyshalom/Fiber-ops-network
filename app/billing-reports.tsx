"use client";

import { useEffect, useState } from "react";
import { Download, LoaderCircle } from "lucide-react";

/**
 * Monthly revenue and collections report (administrators; docs/p9-billing.md §22).
 * Billed = renewals charged to wallets; received = payments into wallets.
 */

type Report = {
  month: string; live: boolean;
  billed: { kobo: number; count: number };
  received: { kobo: number; count: number; byMethod: Array<{ method: string; kobo: number; count: number }> };
  fees: { kobo: number; count: number }; adjustmentsKobo: number; collectionRate: number | null; arpuKobo: number | null;
  subscribers: { added: number; terminated: number; suspended: number; reconnected: number; live: number; grace: number; suspendedNow: number };
  byPlan: Array<{ plan: string; renewals: number; kobo: number; liveNow: number }>;
  byRouter: Array<{ router: string; renewals: number; kobo: number }>;
  trend: Array<{ month: string; billedKobo: number; receivedKobo: number }>;
  owed: { customers: number; kobo: number };
  longestSuspended: Array<{ account: string; customer: string; plan: string; since: string; days: number; owedKobo: number }>;
};

const naira = (kobo: number) => `₦${Math.round(kobo / 100).toLocaleString("en-NG")}`;
const short = (kobo: number) => { const v = kobo / 100; return v >= 1e6 ? `₦${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}m` : v >= 1e3 ? `₦${Math.round(v / 1e3)}k` : `₦${Math.round(v)}`; };
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
const METHOD: Record<string, string> = { PAYSTACK: "Paystack", CASH: "Cash", TRANSFER: "Bank transfer", POS: "POS", OTHER: "Other" };
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

export function BillingReports() {
  const [month, setMonth] = useState(thisMonth);
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setLoading(true); setError("");
    fetch(`/api/billing/reports?month=${month}`, { credentials: "include" })
      .then(async (res) => { const d = await res.json(); if (!res.ok) throw new Error(d.error ?? "Unable to load."); if (alive) setR(d as Report); })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "Unable to load."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [month]);

  return <section className="panel ops-panel bill-reports">
    <div className="bill-form-head">
      <div><span className="eyebrow">REVENUE AND COLLECTIONS</span><h2>{r ? `${new Date(`${r.month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}${r.live ? "" : " · billing in dry run"}` : "Monthly report"}</h2></div>
      <div className="bill-report-controls">
        <label><span className="field-label">Month</span><input id="report-month" className="text-input" type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
        <a className="soft-button" href={`/api/billing/reports?month=${month}&format=csv`}><Download size={13} aria-hidden /> CSV</a>
      </div>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {loading && !r && <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>}
    {r && <div className={loading ? "bill-report-body loading" : "bill-report-body"}>
      {!r.live && <p className="bill-lead">Billing is still in dry run, so renewals are not charged yet: &quot;billed&quot; shows only renewals made by hand or after payments. Received counts every payment recorded.</p>}
      <div className="bill-tiles bill-report-tiles">
        <div className="bill-tile static"><span>Received</span><strong>{naira(r.received.kobo)}</strong><small>{r.received.count} payment{r.received.count === 1 ? "" : "s"}</small></div>
        <div className="bill-tile static"><span>Billed</span><strong>{naira(r.billed.kobo)}</strong><small>{r.billed.count} renewal{r.billed.count === 1 ? "" : "s"}</small></div>
        <div className="bill-tile static"><span>Collected</span><strong>{r.collectionRate === null ? "—" : `${Math.round(r.collectionRate * 100)} %`}</strong><small>received ÷ billed</small></div>
        <div className="bill-tile static"><span>Average per service</span><strong>{r.arpuKobo === null ? "—" : naira(r.arpuKobo)}</strong><small>billed ÷ services renewed</small></div>
        <div className={`bill-tile static ${r.owed.kobo ? "warn" : ""}`}><span>Owed now</span><strong>{naira(r.owed.kobo)}</strong><small>{r.owed.customers} customer{r.owed.customers === 1 ? "" : "s"} in grace or suspended</small></div>
      </div>

      <div className="bill-report-grid">
        <div className="bill-report-card wide">
          <h3 className="bill-h3">Billed and received, last 6 months</h3>
          <TrendChart trend={r.trend} />
        </div>
        <div className="bill-report-card">
          <h3 className="bill-h3">Subscribers this month</h3>
          <dl className="bill-report-dl">
            <div><dt>New</dt><dd>{r.subscribers.added}</dd></div>
            <div><dt>Terminated</dt><dd>{r.subscribers.terminated}</dd></div>
            <div><dt>Suspensions</dt><dd>{r.subscribers.suspended}</dd></div>
            <div><dt>Reconnections</dt><dd>{r.subscribers.reconnected}</dd></div>
            <div><dt>Live now</dt><dd>{r.subscribers.live}</dd></div>
            <div><dt>In grace now</dt><dd>{r.subscribers.grace}</dd></div>
            <div><dt>Suspended now</dt><dd>{r.subscribers.suspendedNow}</dd></div>
          </dl>
          <h3 className="bill-h3">Payments by method</h3>
          {r.received.byMethod.length ? <table className="data-table bill-table"><tbody>{r.received.byMethod.map((m) => <tr key={m.method}><td>{METHOD[m.method] ?? m.method}</td><td className="num">{m.count}</td><td className="num">{naira(m.kobo)}</td></tr>)}</tbody></table> : <p className="nms-sub">No payments this month.</p>}
          {r.fees.count > 0 && <p className="nms-sub">Installation fees charged: {naira(r.fees.kobo)} ({r.fees.count})</p>}
          {r.adjustmentsKobo !== 0 && <p className="nms-sub">Adjustments, refunds and opening balances: {naira(r.adjustmentsKobo)}</p>}
        </div>
      </div>

      <div className="bill-report-grid">
        <div className="bill-report-card">
          <h3 className="bill-h3">Revenue by plan</h3>
          {r.byPlan.length ? <div className="table-wrap"><table className="data-table bill-table"><thead><tr><th>Plan</th><th className="num">Renewals</th><th className="num">Billed</th><th className="num">Live now</th></tr></thead>
            <tbody>{r.byPlan.map((p) => <tr key={p.plan}><td>{p.plan}</td><td className="num">{p.renewals}</td><td className="num">{naira(p.kobo)}</td><td className="num">{p.liveNow}</td></tr>)}</tbody></table></div> : <p className="nms-sub">No renewals this month.</p>}
        </div>
        <div className="bill-report-card">
          <h3 className="bill-h3">Revenue by router</h3>
          {r.byRouter.length ? <div className="table-wrap"><table className="data-table bill-table"><thead><tr><th>Router</th><th className="num">Renewals</th><th className="num">Billed</th></tr></thead>
            <tbody>{r.byRouter.map((p) => <tr key={p.router}><td>{p.router}</td><td className="num">{p.renewals}</td><td className="num">{naira(p.kobo)}</td></tr>)}</tbody></table></div> : <p className="nms-sub">No renewals this month.</p>}
        </div>
      </div>

      <div className="bill-report-card">
        <h3 className="bill-h3">Suspended longest</h3>
        {r.longestSuspended.length ? <div className="table-wrap"><table className="data-table bill-table"><thead><tr><th>Account</th><th>Customer</th><th>Plan</th><th>Since</th><th className="num">Days</th><th className="num">Owes</th></tr></thead>
          <tbody>{r.longestSuspended.map((s) => <tr key={`${s.account}-${s.since}`}><td className="nms-mono">{s.account}</td><td>{s.customer}</td><td>{s.plan}</td><td>{new Date(s.since).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</td><td className="num">{s.days}</td><td className="num">{naira(s.owedKobo)}</td></tr>)}</tbody></table></div>
          : <p className="nms-sub">Nobody is suspended.</p>}
      </div>
    </div>}
  </section>;
}

/** Paired bars per month: billed (slot 1) and received (slot 2), one money axis. */
export function TrendChart({ trend }: { trend: Report["trend"] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (trend.every((t) => !t.billedKobo && !t.receivedKobo)) return <p className="nms-sub">No renewals or payments in these months yet. The bars appear once money is billed or received.</p>;
  const W = 560; const H = 200; const L = 52; const B = 26; const T = 10;
  const max = Math.max(1, ...trend.flatMap((t) => [t.billedKobo, t.receivedKobo]));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const slot = (W - L) / trend.length;
  const bw = Math.min(22, slot / 3);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const bar = (x: number, v: number, cls: string) => {
    const h = Math.max(0, y(0) - y(v));
    if (h <= 0) return null;
    const r = Math.min(4, h);
    return <path className={cls} d={`M${x},${y(0)} V${y(v) + r} Q${x},${y(v)} ${x + r},${y(v)} H${x + bw - r} Q${x + bw},${y(v)} ${x + bw},${y(v) + r} V${y(0)} Z`} />;
  };
  const h = hover !== null ? trend[hover] : null;
  return <div className="bill-trend">
    <div className="bill-trend-key"><span><i className="k-billed" /> Billed</span><span><i className="k-received" /> Received</span></div>
    <div className="bill-trend-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Billed and received per month" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => <g key={t}><line className={t === 0 ? "base" : "grid"} x1={L} x2={W} y1={y(t)} y2={y(t)} /><text className="tick" x={L - 6} y={y(t) + 3} textAnchor="end">{short(t)}</text></g>)}
        {trend.map((t, i) => {
          const cx = L + slot * i + slot / 2;
          return <g key={t.month}>
            {hover === i && <rect className="hover-band" x={L + slot * i + 2} y={T} width={slot - 4} height={H - T - B} />}
            {bar(cx - bw - 1, t.billedKobo, "b-billed")}
            {bar(cx + 1, t.receivedKobo, "b-received")}
            <text className="tick" x={cx} y={H - 8} textAnchor="middle">{monthName(t.month)}</text>
            <rect className="hit" x={L + slot * i} y={0} width={slot} height={H} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${monthName(t.month)}: billed ${naira(t.billedKobo)}, received ${naira(t.receivedKobo)}`} />
          </g>;
        })}
      </svg>
      {h && hover !== null && <div className="bill-trend-tip" style={{ left: `${((L + slot * hover + slot / 2) / W) * 100}%` }}>
        <strong>{monthName(h.month)}</strong><span><i className="k-billed" /> Billed {naira(h.billedKobo)}</span><span><i className="k-received" /> Received {naira(h.receivedKobo)}</span>
        <span>{h.billedKobo ? `Collected ${Math.round((h.receivedKobo / h.billedKobo) * 100)} %` : "Nothing billed"}</span></div>}
    </div>
    <details className="bill-trend-table"><summary>Show as a table</summary>
      <table className="data-table bill-table"><thead><tr><th>Month</th><th className="num">Billed</th><th className="num">Received</th></tr></thead>
        <tbody>{trend.map((t) => <tr key={t.month}><td>{monthName(t.month)}</td><td className="num">{naira(t.billedKobo)}</td><td className="num">{naira(t.receivedKobo)}</td></tr>)}</tbody></table></details>
  </div>;
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
