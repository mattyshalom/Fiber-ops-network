"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Calculator, CheckCircle2, Download, LoaderCircle, Lock, Search } from "lucide-react";
import { AccountsOverview } from "@/app/accounts-overview";
import { MoneyRights, naira, PaystackPanel, WalletPanel } from "@/app/billing-cycle";

/**
 * Accounts (docs/p11-modules.md §8, §18). Overview (app/accounts-overview.tsx): the month's money,
 * checks, customers at risk and operations. Daily desk: today's takings, refunds, Paystack, the daily close,
 * debtors by age, a ledger export for the accounting package, and a customer's wallet for refunds.
 */

type Customer = { id: string; accountRef: string; name: string };
type Day = {
  day: string; today: string; isToday: boolean;
  takings: { totals: Record<string, { count: number; kobo: number }>; totalKobo: number; count: number;
    payments: Array<{ id: string; at: string; kobo: number; method: string; reference: string | null; customer: Customer; by: string | null }> };
  refunds: Array<{ id: string; at: string; kobo: number; description: string; customer: Customer; by: string | null }>;
  paystack: { byStatus: Record<string, { count: number; kobo: number }>; unmatchedNow: number };
  close: { at: string; by: string | null; note: string | null; totalKobo: number; changedSince: boolean } | null;
  debtors: { buckets: Record<string, { count: number; kobo: number }>; totalKobo: number;
    customers: Array<Customer & { phone: string | null; owedKobo: number; days: number; bucket: string; status: string }> };
};

const METHOD: Record<string, string> = { PAYSTACK: "Paystack", CASH: "Cash", TRANSFER: "Bank transfer", POS: "POS", OTHER: "Other" };
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const firstOfMonth = (d: string) => `${d.slice(0, 7)}-01`;

export function AccountsDesk({ canOperate, canManage, view: shownView, onView }: { canOperate: boolean; canManage: boolean; /** Chosen from outside (the Accounts role's menu); otherwise the tabs below. */ view?: "overview" | "desk"; onView?: (v: "overview" | "desk") => void }) {
  const [ownView, setOwnView] = useState<"overview" | "desk">("overview");
  const view = shownView ?? ownView;
  const setView = (v: "overview" | "desk") => { if (onView) onView(v); else setOwnView(v); };
  const [day, setDay] = useState("");
  const [d, setD] = useState<Day | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [q, setQ] = useState(""); const [found, setFound] = useState<Customer[]>([]); const [customer, setCustomer] = useState<Customer | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/billing/accounts${day ? `?day=${day}` : ""}`, { credentials: "include", cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Unable to load.");
      setD(data as Day); setError("");
      if (!day) setDay((data as Day).day);
      setFrom((f) => f || firstOfMonth((data as Day).today)); setTo((t) => t || (data as Day).today);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, [day]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return; }
    const t = setTimeout(() => { void fetch(`/api/billing/customers?q=${encodeURIComponent(q.trim())}`, { credentials: "include" }).then((r) => r.json()).then((r) => setFound(Array.isArray(r) ? r : [])).catch(() => setFound([])); }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const closeTheDay = async () => {
    if (!d) return;
    setBusy(true); setMsg("");
    try {
      const res = await fetch("/api/billing/accounts/close", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ day: d.day, ...(note.trim() ? { note: note.trim() } : {}) }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Unable to close the day.");
      setMsg(`Closed: ${naira(data.totalKobo)} in ${data.count} payment(s).`); setNote(""); await load();
    } catch (e) { setMsg(e instanceof Error ? e.message : "Unable to close the day."); } finally { setBusy(false); }
  };

  return <MoneyRights.Provider value={{ pay: true, finance: true }}><div className="bill-workspace">
    {view === "overview"
      ? <div className="workspace-title"><span className="eyebrow">FINANCE</span><h1>Financial overview</h1>
        <p className="bill-lead">The company&apos;s money at a glance: income, collections, what is owed, the checks to make, and what puts revenue at risk.</p></div>
      : <div className="workspace-title"><span className="eyebrow">FINANCE</span><h1>Daily takings and close</h1>
        <p className="bill-lead">The day&apos;s takings and close, Paystack, who owes, the export for your accounting package, and a customer&apos;s wallet.</p></div>}
    <div className="nms-tabs acc-tabs" role="group" aria-label="Accounts view">
      <button type="button" className={`nms-chip ${view === "overview" ? "active" : ""}`} aria-pressed={view === "overview"} onClick={() => setView("overview")}>Overview</button>
      <button type="button" className={`nms-chip ${view === "desk" ? "active" : ""}`} aria-pressed={view === "desk"} onClick={() => setView("desk")}>Daily desk</button>
    </div>
    {view === "overview" ? <AccountsOverview onOpenDay={(dd) => { setDay(dd); setView("desk"); }} /> : <>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!d ? <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div> : <>
      <section className="panel ops-panel">
        <div className="bill-form-head"><div><span className="eyebrow">TAKINGS</span><h2>{d.isToday ? "Today" : longDay(d.day)}{d.isToday ? <small className="nms-sub"> {longDay(d.day)}</small> : null}</h2></div>
          <label><span className="field-label">Day</span><input className="text-input" type="date" value={day} max={d.today} onChange={(e) => e.target.value && setDay(e.target.value)} /></label></div>
        <div className="bill-tiles">
          <div className="bill-tile static"><span>Received</span><strong>{naira(d.takings.totalKobo)}</strong><small>{d.takings.count} payment{d.takings.count === 1 ? "" : "s"}</small></div>
          {Object.entries(d.takings.totals).sort((a, b) => b[1].kobo - a[1].kobo).map(([m, t]) => <div key={m} className="bill-tile static"><span>{METHOD[m] ?? m}</span><strong>{naira(t.kobo)}</strong><small>{t.count}</small></div>)}
          {d.refunds.length > 0 && <div className="bill-tile static warn"><span>Refunds</span><strong>{naira(-d.refunds.reduce((n, r) => n + r.kobo, 0))}</strong><small>{d.refunds.length}</small></div>}
        </div>
        <div className={`acc-close ${d.close ? (d.close.changedSince ? "warn" : "ok") : ""}`}>
          {d.close
            ? d.close.changedSince
              ? <p><AlertTriangle size={14} aria-hidden /> Closed by {d.close.by ?? "—"} at {naira(d.close.totalKobo)}, but payments for this day have changed since. Check and close again.</p>
              : <p><CheckCircle2 size={14} aria-hidden /> Closed by {d.close.by ?? "—"} on {new Date(d.close.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{d.close.note ? ` — ${d.close.note}` : ""}.</p>
            : <p><Lock size={14} aria-hidden /> Not closed yet. Count the cash and check the bank, then close the day.</p>}
          <div className="bill-row"><label><span className="field-label">Note (optional)</span><input className="text-input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Cash banked at Zenith, teller 123" /></label>
            <button type="button" className="primary-button" disabled={busy} onClick={() => void closeTheDay()}><Lock size={13} aria-hidden /> {d.close ? "Close again" : "Close the day"}</button></div>
          {msg && <p className="bill-notice" role="status">{msg}</p>}
        </div>
        {!d.takings.payments.length ? <div className="ops-empty">No payments on this day.</div>
          : <div className="table-wrap"><table className="data-table compact"><thead><tr><th>Time</th><th>Customer</th><th>Method</th><th>Reference</th><th>Recorded by</th><th className="num">Amount</th></tr></thead>
            <tbody>{d.takings.payments.map((p) => <tr key={p.id}><td>{time(p.at)}</td><td><button type="button" className="text-action" onClick={() => setCustomer(p.customer)}>{p.customer.accountRef} · {p.customer.name}</button></td><td>{METHOD[p.method] ?? p.method}</td><td>{p.reference ?? "—"}</td><td>{p.by ?? "—"}</td><td className="num">{naira(p.kobo)}</td></tr>)}</tbody></table></div>}
        {d.refunds.length > 0 && <><h3 className="acc-h">Refunds</h3><ul className="bill-list">{d.refunds.map((r) => <li key={r.id}>{time(r.at)} · {r.customer.accountRef} · {r.customer.name}: {naira(-r.kobo)} — {r.description}{r.by ? ` (${r.by})` : ""}</li>)}</ul></>}
      </section>

      <PaystackPanel canManage={false} />

      <section className="panel ops-panel">
        <div className="bill-form-head"><div><span className="eyebrow">DEBTORS</span><h2>Who owes · {naira(d.debtors.totalKobo)}</h2></div></div>
        <p className="bill-lead">Customers whose service is in grace or suspended, with what they owe for it after their wallet, by days since their paid period ended.</p>
        <div className="bill-tiles">{Object.entries(d.debtors.buckets).map(([k, v]) => <div key={k} className={`bill-tile static ${k === "90+" && v.count ? "warn" : ""}`}><span>{k} days</span><strong>{naira(v.kobo)}</strong><small>{v.count} customer{v.count === 1 ? "" : "s"}</small></div>)}</div>
        {!d.debtors.customers.length ? <div className="ops-empty">Nobody owes for a paused service.</div>
          : <div className="table-wrap"><table className="data-table compact"><thead><tr><th>Customer</th><th>Phone</th><th>Status</th><th className="num">Days</th><th className="num">Owes</th></tr></thead>
            <tbody>{d.debtors.customers.map((c) => <tr key={c.id}><td><button type="button" className="text-action" onClick={() => setCustomer(c)}>{c.accountRef} · {c.name}</button></td><td>{c.phone ?? "—"}</td><td>{c.status === "SUSPENDED" ? "Suspended" : "Grace"}</td><td className="num">{c.days}</td><td className="num">{naira(c.owedKobo)}</td></tr>)}</tbody></table></div>}
      </section>

      <section className="panel ops-panel">
        <div className="bill-form-head"><div><span className="eyebrow">EXPORT</span><h2><Calculator size={15} aria-hidden /> Ledger for the accounting package</h2></div></div>
        <p className="bill-lead">Every wallet entry (payments, renewals, adjustments, refunds) with date, account, method, reference and amount, as CSV for Excel, QuickBooks, Sage or similar.</p>
        <div className="bill-row">
          <label><span className="field-label">From</span><input className="text-input" type="date" value={from} max={to || d.today} onChange={(e) => setFrom(e.target.value)} /></label>
          <label><span className="field-label">To</span><input className="text-input" type="date" value={to} min={from} max={d.today} onChange={(e) => setTo(e.target.value)} /></label>
          <a className={`soft-button ${from && to ? "" : "disabled"}`} href={from && to ? `/api/billing/accounts/export?from=${from}&to=${to}` : undefined}><Download size={13} aria-hidden /> Download CSV</a>
        </div>
      </section>

      <section className="panel ops-panel">
        <div className="bill-form-head"><div><span className="eyebrow">CUSTOMER</span><h2>Wallet, refunds and adjustments</h2></div></div>
        <label className="desk-search"><Search size={14} aria-hidden /><input className="text-input" placeholder="Name, account, phone or PPPoE user" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a customer" /></label>
        {found.length > 0 && <ul className="desk-list">{found.map((c) => <li key={c.id}><button type="button" className={customer?.id === c.id ? "active" : ""} onClick={() => { setCustomer(c); setQ(""); }}><strong>{c.name}</strong><small>{c.accountRef}</small></button></li>)}</ul>}
        {customer && <><h3 className="acc-h">{customer.accountRef} · {customer.name}</h3><WalletPanel key={customer.id} customerId={customer.id} canOperate={canOperate} canManage={canManage} onChanged={load} /></>}
      </section>
    </>}
    </>}
  </div></MoneyRights.Provider>;
}
