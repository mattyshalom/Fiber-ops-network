"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, LoaderCircle } from "lucide-react";
import { naira } from "@/app/billing-cycle";
import { TrendChart } from "@/app/billing-reports";
import type { AccountsOverview as Overview } from "@/lib/billing/overview";

/**
 * Accounts overview (lib/billing/overview.ts): the month's money compared with last month, a year's
 * trend, the month in figures, cash by method, the checks an accountant watches (day closes,
 * Paystack, manual entries, billing runs), customers and revenue at risk, and the network and field
 * work as they bear on revenue.
 */

const METHOD: Record<string, string> = { PAYSTACK: "Paystack", CASH: "Cash", TRANSFER: "Bank transfer", POS: "POS", OTHER: "Other" };
const KIND: Record<string, string> = { ADJUSTMENT: "Adjustment", REFUND: "Refund", OPENING: "Opening balance" };
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const shortMonth = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short" });
const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)} %`);
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** "12 % up on Nov" / "5 % down on Nov" in words (an arrow is not the only cue). */
function Change({ value, against }: { value: number | null; against: string }) {
  if (value === null) return <small>nothing in {shortMonth(against)} to compare</small>;
  if (Math.abs(value) < 0.005) return <small>same as {shortMonth(against)}</small>;
  return <small className={value > 0 ? "tone-ok-ink" : "tone-bad-ink"}>{value > 0 ? "▲" : "▼"} {Math.round(Math.abs(value) * 100)} % {value > 0 ? "up" : "down"} on {shortMonth(against)}</small>;
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <li className={ok ? "ok" : "warn"}>{ok ? <CheckCircle2 size={13} aria-hidden /> : <AlertTriangle size={13} aria-hidden />}<span>{children}</span></li>;
}

export function AccountsOverview({ onOpenDay }: { onOpenDay: (day: string) => void }) {
  const [month, setMonth] = useState(thisMonth());
  const [o, setO] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setError("");
    fetch(`/api/billing/accounts/overview?month=${month}`, { credentials: "include", cache: "no-store" })
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error((d as { error?: string }).error ?? "Unable to load."); if (alive) setO(d as Overview); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : "Unable to load."); });
    return () => { alive = false; };
  }, [month]);

  if (error) return <div className="form-error" role="alert">{error}</div>;
  if (!o || o.month !== month) return <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>;
  const m = o.money; const c = o.customers; const k = o.controls; const ops = o.operations;
  const methodTotal = m.byMethod.reduce((s, x) => s + x.kobo, 0);
  const statement: Array<[string, number, string?]> = [
    ["Subscriptions billed (renewals)", m.renewalsKobo, `${m.renewals} renewal${m.renewals === 1 ? "" : "s"}`],
    ["Installation and other fees", m.feesKobo, `${m.fees}`],
    ["Total billed", m.billedKobo],
    ["of which VAT (to remit)", m.vatKobo, "inside the amounts billed"],
    ["Cash received", m.receivedKobo, `${m.payments} payment${m.payments === 1 ? "" : "s"}`],
    ["Refunds paid out", -m.refundsKobo, `${m.refunds}`],
    ["Wallet adjustments (net)", m.adjustmentsKobo, "credits less debits by staff"],
    ["Equipment bought into stock", -m.purchasesKobo, "stock receipts with a cost"],
    ["Net cash seen by FiberOps", m.netCashKobo, "received − refunds − stock bought"],
  ];

  return <div className="acc-overview">
    <div className="acc-ov-head">
      <label><span className="field-label">Month</span><input className="text-input" type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} /></label>
      <p className="bill-lead">{monthName(o.month)}, compared with {monthName(o.previousMonth)}. Counted from FiberOps&apos; own records: salaries, rent, bandwidth and other costs stay in your accounting package.</p>
      {!o.live && <p className="acc-ov-note" role="status"><AlertTriangle size={13} aria-hidden /> Billing is in <strong>dry run</strong>: renewals are worked out but not charged, so billed figures stay low until it goes live.</p>}
    </div>

    <div className="bill-tiles acc-ov-tiles">
      <div className="bill-tile static"><span>Cash received</span><strong>{naira(m.receivedKobo)}</strong><Change value={m.change.received} against={o.previousMonth} /></div>
      <div className="bill-tile static"><span>Billed</span><strong>{naira(m.billedKobo)}</strong><Change value={m.change.billed} against={o.previousMonth} /></div>
      <div className={`bill-tile static ${m.collectionRate !== null && m.collectionRate < 0.9 ? "warn" : ""}`}><span>Collection rate</span><strong>{pct(m.collectionRate)}</strong><small>received ÷ billed · {shortMonth(o.previousMonth)} {pct(m.previous.collectionRate)}</small></div>
      <div className="bill-tile static"><span>Monthly recurring revenue</span><strong>{naira(m.mrrKobo)}</strong><small>{c.live} live service{c.live === 1 ? "" : "s"}{m.arpuKobo !== null ? ` · ${naira(m.arpuKobo)} each on average` : ""}</small></div>
      <div className={`bill-tile static ${m.owedKobo ? "warn" : ""}`}><span>Owed by customers</span><strong>{naira(m.owedKobo)}</strong><small>{m.debtors} customer{m.debtors === 1 ? "" : "s"} · now</small></div>
      <div className="bill-tile static"><span>Prepaid credit held</span><strong>{naira(m.creditKobo)}</strong><small>{m.creditHolders} wallet{m.creditHolders === 1 ? "" : "s"} · owed to customers in service</small></div>
    </div>

    <section className="panel ops-panel">
      <div className="bill-form-head"><div><span className="eyebrow">TREND</span><h2>Billed and received, last 12 months</h2></div></div>
      <TrendChart trend={o.trend} />
    </section>

    <div className="acc-ov-grid">
      <section className="panel ops-panel">
        <div className="bill-form-head"><div><span className="eyebrow">THE MONTH IN FIGURES</span><h2>{monthName(o.month)}</h2></div></div>
        <div className="table-wrap"><table className="data-table compact acc-statement"><caption className="sr-only">The month in figures</caption>
          <tbody>{statement.map(([label, kobo, note]) => <tr key={label} className={label.startsWith("Total") || label.startsWith("Net") ? "acc-total" : ""}>
            <th scope="row">{label}{note && <small className="nms-sub">{note}</small>}</th><td className="num">{naira(kobo)}</td></tr>)}</tbody></table></div>
      </section>
      <section className="panel ops-panel">
        <div className="bill-form-head"><div><span className="eyebrow">CASH IN</span><h2>By payment method</h2></div></div>
        {!m.byMethod.length ? <div className="ops-empty">No payments this month.</div>
          : <ul className="acc-methods">{m.byMethod.map((x) => <li key={x.method}>
            <div><strong>{METHOD[x.method] ?? x.method}</strong><span>{naira(x.kobo)} · {x.count} · {pct(methodTotal ? x.kobo / methodTotal : null)}</span></div>
            <div className="acc-meter" aria-hidden><i style={{ width: `${methodTotal ? (x.kobo / methodTotal) * 100 : 0}%` }} /></div></li>)}</ul>}
        {Object.keys(k.paystack).length > 0 && <p className="nms-sub">Paystack this month: {Object.entries(k.paystack).map(([s, v]) => `${s.toLowerCase()} ${v.count} (${naira(v.kobo)})`).join(" · ")}</p>}
      </section>
    </div>

    <section className="panel ops-panel">
      <div className="bill-form-head"><div><span className="eyebrow">CHECKS</span><h2>What needs an accountant&apos;s eye</h2></div></div>
      <ul className="acc-checks">
        <Check ok={!k.notClosed.length}>{k.notClosed.length
          ? <>Days with payments not closed: {k.notClosed.map((d, i) => <span key={d}>{i ? ", " : ""}<button type="button" className="text-action" onClick={() => onOpenDay(d)}>{dayName(d)}</button></span>)}.</>
          : <>Every day with payments up to yesterday is closed ({k.daysClosed} close{k.daysClosed === 1 ? "" : "s"} this month).</>}</Check>
        {k.changed.length > 0 && <Check ok={false}>Payments changed after the close on {k.changed.map((d, i) => <span key={d}>{i ? ", " : ""}<button type="button" className="text-action" onClick={() => onOpenDay(d)}>{dayName(d)}</button></span>)}: check and close again.</Check>}
        <Check ok={!k.paystackUnmatched}>{k.paystackUnmatched ? `${k.paystackUnmatched} Paystack payment${k.paystackUnmatched === 1 ? "" : "s"} not matched to a customer (Daily desk → Paystack).` : "Every Paystack payment is matched to a customer."}</Check>
        <Check ok={!!k.lastRun && k.lastRun.finished && !k.lastRun.tripped}>{!k.lastRun ? "The billing cycle has not run yet."
          : `Last billing run (${k.lastRun.mode === "LIVE" ? "live" : "dry run"}, ${k.lastRun.trigger.toLowerCase()}) ${k.lastRun.finished ? "finished" : "started"} ${new Date(k.lastRun.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}${k.lastRun.tripped ? ": the safety stop held back its suspensions" : ""}.`}</Check>
      </ul>
      <h3 className="acc-h">Refunds and adjustments by staff this month</h3>
      {!k.manual.length ? <div className="ops-empty">None this month.</div>
        : <div className="table-wrap"><table className="data-table compact"><thead><tr><th>When</th><th>Customer</th><th>What</th><th>Why</th><th>By</th><th className="num">Amount</th></tr></thead>
          <tbody>{k.manual.map((e) => <tr key={e.id}><td>{new Date(e.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
            <td>{e.customer.accountRef} · {e.customer.name}</td><td>{KIND[e.kind] ?? e.kind}</td><td>{e.description}</td><td>{e.by ?? "—"}</td><td className="num">{naira(e.kobo)}</td></tr>)}</tbody></table></div>}
    </section>

    <section className="panel ops-panel">
      <div className="bill-form-head"><div><span className="eyebrow">CUSTOMERS</span><h2>Revenue at risk and coming in</h2></div></div>
      <div className="bill-tiles">
        <div className="bill-tile static"><span>Live services</span><strong>{c.live}</strong><small>{c.active} paid up · {c.grace} in grace</small></div>
        <div className={`bill-tile static ${c.suspended ? "warn" : ""}`}><span>Suspended</span><strong>{c.suspended}</strong><small>{c.suspendedThisMonth} this month · {c.reconnected} reconnected</small></div>
        <div className="bill-tile static"><span>New services</span><strong>{c.added}</strong><small>this month</small></div>
        <div className={`bill-tile static ${c.terminated ? "warn" : ""}`}><span>Terminated</span><strong>{c.terminated}</strong><small>churn {pct(c.churnRate)}</small></div>
        <div className="bill-tile static"><span>Renewals due in 7 days</span><strong>{naira(c.dueNext7.kobo)}</strong><small>{c.dueNext7.count} service{c.dueNext7.count === 1 ? "" : "s"}</small></div>
      </div>
    </section>

    <section className="panel ops-panel">
      <div className="bill-form-head"><div><span className="eyebrow">OPERATIONS</span><h2>Network and field work, now</h2></div></div>
      <p className="bill-lead">Customers who cannot use what they pay for ask for refunds and leave: this is the part of operations that touches revenue.</p>
      <div className="bill-tiles">
        {ops.devices && <div className={`bill-tile static ${ops.devices.down ? "warn" : ""}`}><span>Network devices down</span><strong>{ops.devices.down}</strong><small>of {ops.devices.total} monitored</small></div>}
        {ops.onts && <div className={`bill-tile static ${ops.onts.offline ? "warn" : ""}`}><span>Customer ONUs offline</span><strong>{ops.onts.offline}</strong><small>of {ops.onts.total}</small></div>}
        {ops.incidents && <div className={`bill-tile static ${ops.incidents.open ? "warn" : ""}`}><span>Open incidents</span><strong>{ops.incidents.open}</strong><small>{ops.incidents.customersAffected} customer{ops.incidents.customersAffected === 1 ? "" : "s"} affected</small></div>}
        <div className="bill-tile static"><span>Field jobs open</span><strong>{ops.jobsOpen}</strong><small>installs, faults and replacements</small></div>
        {ops.stock && <div className={`bill-tile static ${ops.stock.low ? "warn" : ""}`}><span>Stock value</span><strong>{naira(ops.stock.valueKobo)}</strong><small>{ops.stock.low} item{ops.stock.low === 1 ? "" : "s"} low</small></div>}
      </div>
    </section>
  </div>;
}
