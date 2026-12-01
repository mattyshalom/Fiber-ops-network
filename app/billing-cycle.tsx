"use client";

import { createContext, useCallback, useContext, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Banknote, CheckCircle2, Copy, CreditCard, Landmark, Link2, LoaderCircle, Mail, MessageCircle, Play, ShieldAlert, ShieldCheck, X } from "lucide-react";

/**
 * Billing cycle screens (docs/p9-billing.md §4, §6, slice B3): the mode (dry
 * run / live) and settings, run reports, and a customer's wallet.
 */

type Settings = { mode: "DRY_RUN" | "LIVE"; graceDays: number; suspendFrom: string; suspendTo: string; suspendDays: number[]; breakerPercent: number; breakerMinimum: number; reminderDays: number[]; timeZone: string; termDiscount3: number; termDiscount12: number };
type RunSummary = Record<string, number>;
type Run = { id: string; mode: string; trigger: string; startedAt: string; finishedAt: string | null; tripped: boolean; summary: RunSummary };
type Item = { subscriptionId: string; customer: string; plan: string; step: string; detail: string; applied: boolean };
type Wallet = {
  customer: { id: string; accountRef: string; name: string; email: string | null; phone: string | null; whatsappOptIn: boolean; telegramChatId?: string | null }; balanceKobo: number;
  paystackAccount: { bankName: string | null; accountNumber: string | null; accountName: string | null } | null;
  entries: Array<{ id: string; kind: string; amountKobo: number; description: string; reference: string | null; method: string | null; createdAt: string; docNumber: number | null;
    /** The latest e-mail of its invoice / receipt. */
    email: { status: string; toAddress: string | null; sentAt: string | null; lastError: string | null; createdAt: string } | null }>;
  notices: Array<{ id: string; kind: string; status: string; channel: string | null; lastError: string | null; createdAt: string }>;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}
export const naira = (kobo: number) => `${kobo < 0 ? "−" : ""}₦${(Math.abs(kobo) / 100).toLocaleString("en-NG", { minimumFractionDigits: kobo % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const STEP: Record<string, string> = { RENEW: "Renewed", ACTIVATE: "Reactivated", GRACE: "Grace", SUSPEND: "Suspended", WAIT: "Waiting for hours", REMIND: "Reminder", BLOCKED: "Blocked by breaker" };
const NOTICE: Record<string, string> = { DUE_5D: "Due in 5 days", DUE_1D: "Due tomorrow", GRACE: "Grace started", SUSPENDED: "Suspended", RESTORED: "Back on", RENEWED: "Receipt" };

export function BillingCycle({ canManage }: { canManage: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [open, setOpen] = useState<{ run: Run; items: Item[] } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [goLive, setGoLive] = useState<string | null>(null);
  const load = useCallback(async () => { const [s, r] = await Promise.all([api<Settings>("/api/billing/settings"), api<Run[]>("/api/billing/runs")]); setSettings(s); setDraft(s); setRuns(r); }, []);
  useEffect(() => { void load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")); }, [load]);

  const save = async (body: Partial<Settings> & { confirm?: string }, what: string) => {
    setBusy(what); setError(""); setNotice("");
    try { const s = await api<Settings>("/api/billing/settings", { method: "PUT", body: JSON.stringify(body) }); setSettings(s); setDraft(s); setGoLive(null); setNotice(what === "mode" ? (s.mode === "LIVE" ? "Billing is live." : "Back to dry run: nothing is charged or suspended.") : "Settings saved."); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); } finally { setBusy(""); }
  };
  const runNow = async () => {
    setBusy("run"); setError(""); setNotice("");
    try { const r = await api<Run & { items: Item[] }>("/api/billing/runs", { method: "POST" }); setOpen({ run: r, items: r.items }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to run."); } finally { setBusy(""); }
  };
  const openRun = async (r: Run) => { try { const full = await api<Run & { items: Item[] }>(`/api/billing/runs/${r.id}`); setOpen({ run: full, items: full.items }); } catch (e) { setError(e instanceof Error ? e.message : "Unable to open."); } };

  if (!settings || !draft) return <section className="panel ops-panel">{error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>}</section>;
  const liveMode = settings.mode === "LIVE";
  return <section className="panel ops-panel bill-cycle">
    <div className={`bill-mode ${liveMode ? "live" : "dry"}`}>
      {liveMode ? <ShieldCheck size={18} aria-hidden /> : <ShieldAlert size={18} aria-hidden />}
      <div><strong>{liveMode ? "Live: wallets are charged and unpaid services suspended automatically" : "Dry run: nothing is charged, changed or suspended"}</strong>
        <p>{liveMode ? `Renewals any time; suspensions only ${settings.suspendFrom}–${settings.suspendTo} (${settings.timeZone}) on ${settings.suspendDays.length === 7 ? "every day" : settings.suspendDays.map((d) => DAYS[d]).join(", ")}; a run that would suspend more than ${settings.breakerPercent} % (and over ${settings.breakerMinimum}) of live services suspends nobody.` : "Each hour the cycle reports what it would do. Compare the reports with your current system for a full billing cycle, then switch to live."}</p></div>
      {canManage && (liveMode
        ? <button type="button" className="soft-button" disabled={!!busy} onClick={() => { if (window.confirm("Switch back to dry run? Renewals and suspensions stop until you switch to live again.")) void save({ mode: "DRY_RUN" }, "mode"); }}>Switch to dry run</button>
        : goLive === null ? <button type="button" className="primary-button" onClick={() => setGoLive("")}>Switch to live…</button>
          : <form className="bill-golive" onSubmit={(e) => { e.preventDefault(); void save({ mode: "LIVE", confirm: goLive }, "mode"); }}>
              <label><span className="field-label">Type LIVE to confirm</span><input className="text-input" value={goLive} onChange={(e) => setGoLive(e.target.value)} autoFocus /></label>
              <button type="submit" className="primary-button" disabled={goLive !== "LIVE" || !!busy}>Go live</button><button type="button" className="text-action" onClick={() => setGoLive(null)}>Cancel</button></form>)}
    </div>
    {notice && <p className="bill-notice" role="status"><CheckCircle2 size={12} aria-hidden /> {notice}</p>}
    {error && <div className="form-error" role="alert">{error}</div>}

    {canManage && <form className="bill-form" onSubmit={(e) => { e.preventDefault(); void save({ graceDays: draft.graceDays, suspendFrom: draft.suspendFrom, suspendTo: draft.suspendTo, suspendDays: draft.suspendDays, breakerPercent: draft.breakerPercent, breakerMinimum: draft.breakerMinimum, reminderDays: draft.reminderDays, termDiscount3: draft.termDiscount3 ?? 0, termDiscount12: draft.termDiscount12 ?? 0 }, "settings"); }}>
      <div className="bill-row">
        <label><span className="field-label">Grace days (new subscribers)</span><input className="text-input" type="number" min={0} max={30} value={draft.graceDays} onChange={(e) => setDraft({ ...draft, graceDays: Number(e.target.value) })} /></label>
        <label><span className="field-label">Suspend from</span><input className="text-input" type="time" value={draft.suspendFrom} onChange={(e) => setDraft({ ...draft, suspendFrom: e.target.value })} /></label>
        <label><span className="field-label">Suspend until</span><input className="text-input" type="time" value={draft.suspendTo} onChange={(e) => setDraft({ ...draft, suspendTo: e.target.value })} /></label>
        <label><span className="field-label">Breaker: more than %</span><input className="text-input" type="number" min={0.5} max={100} step={0.5} value={draft.breakerPercent} onChange={(e) => setDraft({ ...draft, breakerPercent: Number(e.target.value) })} /></label>
        <label><span className="field-label">…and more than</span><input className="text-input" type="number" min={1} value={draft.breakerMinimum} onChange={(e) => setDraft({ ...draft, breakerMinimum: Number(e.target.value) })} /></label>
        <label title="Customers who pay 3 months at a time get this discount on each renewal"><span className="field-label">3 months: discount %</span><input className="text-input" type="number" min={0} max={50} step={0.5} value={draft.termDiscount3 ?? 0} onChange={(e) => setDraft({ ...draft, termDiscount3: Number(e.target.value) })} /></label>
        <label title="Customers who pay 12 months at a time get this discount (8.33 % = one month free)"><span className="field-label">12 months: discount %</span><input className="text-input" type="number" min={0} max={50} step={0.01} value={draft.termDiscount12 ?? 0} onChange={(e) => setDraft({ ...draft, termDiscount12: Number(e.target.value) })} /></label>
      </div>
      <div className="bill-row">
        <div className="bill-days" role="group" aria-labelledby="bill-days-label"><span className="field-label" id="bill-days-label">Suspension days</span>{DAYS.map((d, i) => <label key={d} className="bill-check"><input type="checkbox" checked={draft.suspendDays.includes(i)} onChange={(e) => setDraft({ ...draft, suspendDays: e.target.checked ? [...draft.suspendDays, i].sort() : draft.suspendDays.filter((x) => x !== i) })} /> {d}</label>)}</div>
        <button type="submit" className="soft-button" disabled={!!busy}>{busy === "settings" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save settings</button>
        <button type="button" className="primary-button" disabled={!!busy} onClick={() => void runNow()}>{busy === "run" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Play size={13} aria-hidden />} Run now ({liveMode ? "live" : "dry run"})</button>
      </div>
    </form>}

    <DocumentDetailsPanel canManage={canManage} />
    <PaystackPanel canManage={canManage} />
    <WhatsAppPanel canManage={canManage} />
    <SupportContactPanel canManage={canManage} />
    {canManage && <DigestPanel />}
    <OutagePanel canManage={canManage} />

    <h3 className="bill-h3">Runs</h3>
    {!runs.length ? <div className="ops-empty">No runs yet. The billing worker runs the cycle every few minutes (dry runs hourly){canManage ? "; or press Run now." : "."}</div>
      : <div className="table-wrap"><table className="data-table bill-table"><thead><tr><th>When</th><th>Mode</th><th className="num">Renewed</th><th className="num">Grace</th><th className="num">Suspended</th><th className="num">Reactivated</th><th className="num">Reminders</th><th></th></tr></thead>
        <tbody>{runs.map((r) => <tr key={r.id} onClick={() => void openRun(r)} className={open?.run.id === r.id ? "selected" : ""}>
          <td>{when(r.startedAt)}<small className="nms-sub">{r.trigger === "PAYMENT" ? "after a payment" : r.trigger === "MANUAL" ? "run by hand" : "scheduled"}</small></td>
          <td>{r.mode === "LIVE" ? "Live" : "Dry run"}{r.tripped && <span className="bill-status tone-bad"><AlertTriangle size={11} aria-hidden /> breaker</span>}</td>
          <td className="num">{r.summary.RENEW ?? 0}</td><td className="num">{r.summary.GRACE ?? 0}</td><td className="num">{r.summary.SUSPEND ?? 0}{r.summary.BLOCKED ? ` (+${r.summary.BLOCKED} blocked)` : ""}</td><td className="num">{r.summary.ACTIVATE ?? 0}</td><td className="num">{r.summary.REMIND ?? 0}</td>
          <td><button type="button" className="text-action">Details</button></td></tr>)}</tbody></table></div>}
    {open && <div className="bill-detail">
      <div className="bill-form-head"><div><span className="eyebrow">{open.run.mode === "LIVE" ? "LIVE RUN" : "DRY RUN — NOTHING WAS CHANGED"} · {when(open.run.startedAt)}</span><h2>{open.items.length} item{open.items.length === 1 ? "" : "s"}</h2></div>
        <button type="button" className="icon-button small" aria-label="Close" onClick={() => setOpen(null)}><X size={14} /></button></div>
      {open.run.tripped && <p className="bill-mode-warn"><AlertTriangle size={13} aria-hidden /> The circuit breaker stopped the suspensions of this run. Check that payments are coming in (Paystack, bank), then run again or raise the limit.</p>}
      {!open.items.length ? <p className="nms-sub">Nothing to do.</p> : <div className="table-wrap"><table className="data-table"><thead><tr><th>Customer</th><th>Plan</th><th>Action</th><th>Detail</th></tr></thead>
        <tbody>{open.items.map((i, n) => <tr key={n}><td>{i.customer}</td><td>{i.plan}</td><td>{i.step === "SUSPEND" && !i.applied && open.run.mode === "LIVE" ? STEP.BLOCKED : STEP[i.step] ?? i.step}{!i.applied && open.run.mode !== "LIVE" ? <small className="nms-sub">would be</small> : null}</td><td>{i.step === "REMIND" ? NOTICE[i.detail] ?? i.detail : i.detail}</td></tr>)}</tbody></table></div>}
    </div>}
  </section>;
}

/** Money rights on the subscriber page (Accounts role, docs/p11-modules.md §11): record payments; adjust and refund. */
export const MoneyRights = createContext({ pay: false, finance: false });

/** A customer's wallet on the subscriber page: balance, record a payment, adjust, statement, messages. */
export function WalletPanel({ customerId, canOperate, canManage, onChanged }: { customerId: string; canOperate: boolean; canManage: boolean; onChanged: () => Promise<unknown> }) {
  const money = useContext(MoneyRights);
  const canPay = canOperate || money.pay;
  const canAdjust = canManage || money.finance;
  const [w, setW] = useState<Wallet | null>(null);
  const [form, setForm] = useState<{ type: "payment" | "adjust" | "refund"; amount: string; method: string; reference: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [charge, setCharge] = useState<{ category: string; description: string; serial: string; amount: string; vat: string } | null>(null);
  const load = useCallback(() => api<Wallet>(`/api/billing/customers/${customerId}/wallet`).then(setW).catch((e) => setError(e instanceof Error ? e.message : "Unable to load the wallet.")), [customerId]);
  /** E-mail one invoice or receipt now (the address prompt is also the confirmation). */
  const emailDoc = async (e: Wallet["entries"][number]) => {
    const label = `${e.kind === "PAYMENT" ? "receipt" : "invoice"}${e.docNumber ? ` #${e.docNumber}` : ""}`;
    const to = window.prompt(`E-mail this ${label} (PDF) to the customer at:`, w?.customer.email ?? "");
    if (to === null) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await api<{ status: string; lastError: string | null; toAddress: string | null }>(`/api/billing/documents/${e.id}/email`, { method: "POST", body: JSON.stringify({ to: to.trim() || null }) });
      if (r.status === "SENT") setNotice(`The ${label} was e-mailed to ${r.toAddress}.`);
      else setError(`Not sent: ${r.lastError ?? "unknown"}${r.status === "PENDING" ? " It will be tried again in 10 minutes." : ""}`);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to e-mail it."); } finally { setBusy(false); }
  };
  const addCharge = async (e: FormEvent) => {
    e.preventDefault(); if (!charge) return; setBusy(true); setError(""); setNotice("");
    try {
      const r = await api<{ docNumber: number | null }>(`/api/billing/customers/${customerId}/charges`, { method: "POST", body: JSON.stringify({ category: charge.category, description: charge.description, serial: charge.serial || null, amountKobo: Math.round(Number(charge.amount) * 100), vatPercent: charge.vat ? Number(charge.vat) : null }) });
      setNotice(`Charged; invoice number ${r.docNumber ?? "—"}.`); setCharge(null); await Promise.all([load(), onChanged()]);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to charge."); } finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, [load]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setBusy(true); setError(""); setNotice("");
    const amountKobo = Math.round(Number(form.amount) * 100);
    try {
      const r = form.type === "payment"
        ? await api<{ duplicate: boolean; balanceKobo: number; run: { mode: string; items: Item[] } | null }>(`/api/billing/customers/${customerId}/payments`, { method: "POST", body: JSON.stringify({ amountKobo, method: form.method, ...(form.reference.trim() ? { reference: form.reference.trim() } : {}), ...(form.note.trim() ? { note: form.note.trim() } : {}) }) })
        : await api<{ balanceKobo: number; run: { mode: string; items: Item[] } | null; duplicate?: boolean }>(`/api/billing/customers/${customerId}/adjustments`, { method: "POST", body: JSON.stringify(form.type === "refund"
          ? { amountKobo: -Math.abs(amountKobo), reason: form.note.trim(), kind: "REFUND" } // money paid back to the customer leaves the wallet
          : { amountKobo, reason: form.note.trim() }) });
      const done = r.run?.items.filter((i) => i.applied).map((i) => `${STEP[i.step] ?? i.step}: ${i.plan}`) ?? [];
      setNotice(r.duplicate ? "That reference was already recorded; nothing changed." : `Recorded. Balance ${naira(r.balanceKobo)}.${r.run?.mode === "DRY_RUN" ? " Billing is in dry run, so nothing was renewed." : done.length ? ` ${done.join("; ")}.` : ""}`);
      setForm(null); await Promise.all([load(), onChanged()]);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setBusy(false); }
  };
  if (!w) return <section>{error ? <div className="form-error">{error}</div> : <p className="nms-sub">Loading wallet…</p>}</section>;
  return <section className="bill-wallet">
    <div className="bill-wallet-head"><div><span className="field-label">Wallet</span><strong className={w.balanceKobo < 0 ? "tone-bad-ink" : ""}>{naira(w.balanceKobo)}</strong></div>
      {canPay && !form && <button type="button" className="soft-button" onClick={() => setForm({ type: "payment", amount: "", method: "TRANSFER", reference: "", note: "" })}><Banknote size={13} aria-hidden /> Record payment</button>}
      {canAdjust && !form && <button type="button" className="text-action" onClick={() => setForm({ type: "adjust", amount: "", method: "", reference: "", note: "" })}>Adjust…</button>}
      {canAdjust && !form && <button type="button" className="text-action" onClick={() => setForm({ type: "refund", amount: "", method: "", reference: "", note: "" })}>Refund…</button>}
      {(canManage || money.finance) && !form && !charge && <button type="button" className="text-action" onClick={() => setCharge({ category: "EQUIPMENT", description: "", serial: "", amount: "", vat: "" })}>Charge…</button>}
      <a className="text-action" href={`/api/billing/customers/${customerId}/statement?months=3`} title="Statement of the last 3 months (PDF)">Statement PDF</a>
      <button type="button" className="text-action" onClick={() => { void api<{ url: string }>(`/api/billing/customers/${customerId}/preview`, { method: "POST" }).then((r) => window.open(r.url, "_blank", "noopener")).catch((e) => setError(e instanceof Error ? e.message : "Unable to open the preview.")); }} title="Open this customer's page as they see it (read-only, 1 hour)">View as customer</button>
      {!w.customer.email && <small className="nms-sub">No e-mail address: reminders and Paystack need one.</small>}
    </div>
    <PaystackForCustomer customerId={customerId} wallet={w} canOperate={canPay} onChanged={load} />
    <ContactForCustomer wallet={w} canOperate={canOperate} onChanged={load} />
    {form && <form className="bill-change" onSubmit={(e) => void submit(e)}>
      <strong>{form.type === "payment" ? "Payment received" : form.type === "refund" ? "Money paid back to the customer" : "Credit (+) or debit (−)"}</strong>
      <input className="text-input" type="number" step="0.01" min={form.type === "refund" ? "0.01" : undefined} placeholder="Amount (₦)" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} aria-label="Amount in naira" />
      {form.type === "payment" && <>
        <select className="select-input" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })} aria-label="How it was paid"><option value="TRANSFER">Bank transfer</option><option value="CASH">Cash</option><option value="POS">POS</option><option value="OTHER">Other</option></select>
        <input className="text-input" placeholder="Reference (teller, receipt no.)" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
      </>}
      <input className="text-input" placeholder={form.type === "payment" ? "Note (optional)" : "Reason (kept on the statement)"} required={form.type !== "payment"} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button>
      <button type="button" className="text-action" onClick={() => setForm(null)}>Cancel</button>
    </form>}
    {charge && <form className="bill-change" onSubmit={(e) => void addCharge(e)}>
      <strong>One-off charge (an invoice)</strong>
      <select className="select-input" value={charge.category} onChange={(e) => setCharge({ ...charge, category: e.target.value })} aria-label="What for"><option value="EQUIPMENT">Equipment</option><option value="INSTALLATION">Installation or relocation work</option><option value="OTHER">Other</option></select>
      <input className="text-input" placeholder="What, e.g. ONU HG8546M" required minLength={3} maxLength={160} value={charge.description} onChange={(e) => setCharge({ ...charge, description: e.target.value })} />
      {charge.category === "EQUIPMENT" && <input className="text-input" placeholder="Serial (optional)" maxLength={60} value={charge.serial} onChange={(e) => setCharge({ ...charge, serial: e.target.value })} />}
      <input className="text-input" type="number" step="0.01" min="1" placeholder="Amount (₦)" required value={charge.amount} onChange={(e) => setCharge({ ...charge, amount: e.target.value })} aria-label="Amount in naira" />
      <input className="text-input" type="number" step="0.5" min="0" max="50" placeholder="VAT % included (optional)" value={charge.vat} onChange={(e) => setCharge({ ...charge, vat: e.target.value })} aria-label="VAT included" />
      <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Charge</button>
      <button type="button" className="text-action" onClick={() => setCharge(null)}>Cancel</button>
    </form>}
    {notice && <p className="bill-notice" role="status"><CheckCircle2 size={12} aria-hidden /> {notice}</p>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {w.entries.length > 0 && <div className="table-wrap"><table className="data-table compact"><thead><tr><th>When</th><th>What</th><th className="num">Amount</th><th></th></tr></thead>
      <tbody>{w.entries.slice(0, 12).map((e) => <tr key={e.id}><td>{when(e.createdAt)}</td><td>{e.description}{e.reference ? <small className="nms-sub">{e.reference}</small> : null}</td><td className={`num ${e.amountKobo < 0 ? "" : "tone-ok-ink"}`}>{e.amountKobo > 0 ? "+" : ""}{naira(e.amountKobo)}</td>
        <td>{(e.kind === "PAYMENT" || e.kind === "RENEWAL" || e.kind === "FEE") && <span className="bill-doc">
          <a className="text-action" href={`/api/billing/documents/${e.id}`}>{e.kind === "PAYMENT" ? "Receipt" : "Invoice"}{e.docNumber ? ` #${e.docNumber}` : ""}</a>
          {canPay && <button type="button" className="text-action" disabled={busy} onClick={() => void emailDoc(e)} title="E-mail it to the customer (PDF)"><Mail size={11} aria-hidden /> E-mail</button>}
          {e.email && <small className={e.email.status === "SENT" || e.email.status === "PENDING" ? "nms-sub" : "tone-bad-ink"} title={e.email.lastError ?? undefined}>
            {e.email.status === "SENT" ? `e-mailed ${e.email.sentAt ? when(e.email.sentAt) : ""}${e.email.toAddress ? ` to ${e.email.toAddress}` : ""}` : e.email.status === "PENDING" ? "e-mail queued" : `not e-mailed: ${e.email.lastError ?? e.email.status.toLowerCase()}`}</small>}
        </span>}</td></tr>)}</tbody></table></div>}
    {w.notices.length > 0 && <ul className="bill-list">{w.notices.slice(0, 8).map((n) => <li key={n.id}><time>{when(n.createdAt)}</time> {NOTICE[n.kind] ?? n.kind}: {n.status === "SENT" ? `e-mailed` : n.status === "NO_CHANNEL" ? <span className="nms-sub">not sent — {n.lastError}</span> : n.status === "FAILED" ? <span className="tone-bad-ink">failed — {n.lastError}</span> : "queued"}</li>)}</ul>}
  </section>;
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="text-action" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}><Copy size={11} aria-hidden /> {done ? "Copied" : "Copy"}</button>;
}

type PaystackView = { configured: boolean; mode: "TEST" | "LIVE" | null; keyHint: string | null; dvaBank: string; checkIps: boolean; webhookPath: string };
type PaystackPayment = { reference: string; amountKobo: number; status: string; channel: string | null; source: string; paidAt: string | null; detail: string | null; payerEmail: string | null; createdAt: string; customer: { id: string; accountRef: string; name: string } | null };

/** Paystack set-up (administrators) and payments needing attention (Billing cycle tab). */
export function PaystackPanel({ canManage }: { canManage: boolean }) {
  const [s, setS] = useState<PaystackView | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [payments, setPayments] = useState<{ payments: PaystackPayment[]; unmatched: number } | null>(null);
  const [assignFor, setAssignFor] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Array<{ id: string; accountRef: string; name: string }>>([]);
  const load = useCallback(async () => { const [v, p] = await Promise.all([api<PaystackView>("/api/billing/paystack/settings"), api<{ payments: PaystackPayment[]; unmatched: number }>("/api/billing/paystack/payments")]); setS(v); setPayments(p); }, []);
  useEffect(() => { void load().catch(() => {}); }, [load]);
  useEffect(() => { if (!assignFor) return; const t = setTimeout(() => { void api<Array<{ id: string; accountRef: string; name: string }>>(`/api/billing/customers?q=${encodeURIComponent(q)}`).then(setFound).catch(() => setFound([])); }, 200); return () => clearTimeout(t); }, [q, assignFor]);
  const save = async (body: Record<string, unknown>) => {
    setBusy(true); setMsg(null);
    try { setS(await api<PaystackView>("/api/billing/paystack/settings", { method: "PUT", body: JSON.stringify(body) })); setKey(""); setMsg({ ok: true, text: body.secretKey ? "Key accepted by Paystack and saved." : "Saved." }); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to save." }); } finally { setBusy(false); }
  };
  const assign = async (reference: string, customerId: string) => {
    setBusy(true); setMsg(null);
    try { await api("/api/billing/paystack/payments", { method: "POST", body: JSON.stringify({ reference, customerId }) }); setAssignFor(null); setQ(""); setMsg({ ok: true, text: "Payment credited to the customer." }); await load(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to assign." }); } finally { setBusy(false); }
  };
  if (!s) return null;
  const webhookUrl = typeof window === "undefined" ? s.webhookPath : `${window.location.origin}${s.webhookPath}`;
  const attention = payments?.payments.filter((p) => p.status === "UNMATCHED") ?? [];
  return <section className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">PAYMENTS · PAYSTACK</span><h2><CreditCard size={15} aria-hidden /> {s.configured ? `Paystack connected (${s.mode === "LIVE" ? "live" : "test"} key ${s.keyHint})` : "Paystack not set up"}</h2></div></div>
    <p className="bill-lead">Customers pay by card or by transfer to their own bank account number; Paystack tells the app, the payment is confirmed with Paystack, credited once and the service renews and reconnects at once. A check every 15 minutes catches any payment whose notice was missed.</p>
    {canManage && <form className="bill-row" onSubmit={(e) => { e.preventDefault(); void save({ ...(key.trim() ? { secretKey: key.trim() } : {}), dvaBank: s.dvaBank, checkIps: s.checkIps }); }}>
      <label><span className="field-label">Secret key (Paystack → Settings → API keys)</span><input className="text-input nms-mono" type="password" autoComplete="off" placeholder={s.configured ? "saved — paste a new one to replace" : "sk_test_… or sk_live_…"} value={key} onChange={(e) => setKey(e.target.value)} /></label>
      <label><span className="field-label">Bank for customer accounts</span><select className="select-input" value={s.dvaBank} onChange={(e) => setS({ ...s, dvaBank: e.target.value })}><option value="wema-bank">Wema Bank</option><option value="titan-paystack">Titan Trust (Paystack)</option><option value="test-bank">Test bank (test key)</option></select></label>
      <label className="bill-check"><input type="checkbox" checked={s.checkIps} onChange={(e) => setS({ ...s, checkIps: e.target.checked })} /> Accept notices only from Paystack&apos;s addresses</label>
      <button type="submit" className="soft-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button>
    </form>}
    {s.configured && <p className="bill-lead">Webhook URL to paste in Paystack (Settings → API Keys &amp; Webhooks): <code>{webhookUrl}</code> <CopyButton text={webhookUrl} /> — it must be reachable from the internet (hosting).</p>}
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
    {attention.length > 0 && <>
      <h3 className="bill-h3"><AlertTriangle size={12} aria-hidden /> {attention.length} payment{attention.length === 1 ? "" : "s"} not matched to a customer</h3>
      <div className="table-wrap"><table className="data-table"><thead><tr><th>Paid</th><th className="num">Amount</th><th>Payer</th><th>Why</th><th></th></tr></thead>
        <tbody>{attention.map((p) => <tr key={p.reference}><td>{when(p.paidAt ?? p.createdAt)}<small className="nms-sub">{p.reference}</small></td><td className="num">{naira(p.amountKobo)}</td><td>{p.payerEmail ?? "—"}<small className="nms-sub">{p.channel ?? ""}</small></td><td>{p.detail}</td>
          <td>{assignFor === p.reference
            ? <div className="bill-assign"><input className="text-input" autoFocus placeholder="Find the customer" value={q} onChange={(e) => setQ(e.target.value)} />
                <ul className="bill-pick-list">{found.map((c) => <li key={c.id}><button type="button" disabled={busy} onClick={() => { if (window.confirm(`Credit ${naira(p.amountKobo)} to ${c.accountRef} · ${c.name}?`)) void assign(p.reference, c.id); }}><strong>{c.accountRef}</strong> · {c.name}</button></li>)}</ul>
                <button type="button" className="text-action" onClick={() => setAssignFor(null)}>Cancel</button></div>
            : <button type="button" className="text-action" onClick={() => { setAssignFor(p.reference); setQ(""); }}>Assign…</button>}</td></tr>)}</tbody></table></div>
    </>}
  </section>;
}

/** On a customer's wallet: their own bank account number, and a payment link. */
function PaystackForCustomer({ customerId, wallet, canOperate, onChanged }: { customerId: string; wallet: Wallet; canOperate: boolean; onChanged: () => Promise<unknown> }) {
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState<{ url: string; amountKobo: number } | null>(null);
  const [error, setError] = useState("");
  const act = async (action: "link" | "account") => {
    setBusy(action); setError("");
    try {
      const r = await api<{ url?: string; amountKobo?: number }>(`/api/billing/customers/${customerId}/paystack`, { method: "POST", body: JSON.stringify({ action }) });
      if (action === "link" && r.url) setLink({ url: r.url, amountKobo: r.amountKobo ?? 0 });
      if (action === "account") await onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Paystack request failed."); } finally { setBusy(""); }
  };
  const acct = wallet.paystackAccount;
  return <div className="bill-paystack">
    {acct?.accountNumber
      ? <p><Landmark size={13} aria-hidden /> Pays by transfer to <strong className="nms-mono">{acct.accountNumber}</strong> · {acct.bankName} · {acct.accountName} <CopyButton text={`${acct.accountNumber} ${acct.bankName ?? ""}`} /></p>
      : canOperate && <button type="button" className="text-action" disabled={!!busy || !wallet.customer.email} onClick={() => void act("account")} title={wallet.customer.email ? "A bank account number for this customer at Paystack: transfers to it are credited automatically" : "Add the customer's e-mail first"}>{busy === "account" ? <LoaderCircle size={11} className="spin" aria-hidden /> : <Landmark size={11} aria-hidden />} Create bank account</button>}
    {canOperate && <button type="button" className="text-action" disabled={!!busy || !wallet.customer.email} onClick={() => void act("link")}>{busy === "link" ? <LoaderCircle size={11} className="spin" aria-hidden /> : <Link2 size={11} aria-hidden />} Payment link</button>}
    {link && <p className="bill-notice">Link for {naira(link.amountKobo)}: <a href={link.url} target="_blank" rel="noreferrer" className="nms-mono">{link.url}</a> <CopyButton text={link.url} /> — send it by WhatsApp, SMS or e-mail.</p>}
    {error && <small className="form-error">{error}</small>}
  </div>;
}

type WaView = { provider: "meta" | "twilio" | null; meta: { phoneNumberId: string; apiVersion: string; language: string; hasToken: boolean }; twilio: { accountSid: string; from: string; hasToken: boolean };
  templates: Partial<Record<"reminder" | "suspended" | "receipt" | "code" | "ticket", string>>; ready: Record<string, boolean>; test?: { ok: boolean; text: string } | null };
const WA_TEMPLATES: Array<{ key: "reminder" | "suspended" | "receipt" | "code" | "ticket" | "outage" | "restored"; label: string; vars: string }> = [
  { key: "reminder", label: "Reminder (due soon, grace)", vars: "{{1}} name · {{2}} plan · {{3}} paid-up date · {{4}} amount · {{5}} how to pay" },
  { key: "suspended", label: "Service paused", vars: "{{1}} name · {{2}} plan · {{3}} amount · {{4}} how to pay" },
  { key: "receipt", label: "Receipt / back on", vars: "{{1}} name · {{2}} amount · {{3}} plan · {{4}} paid up to · {{5}} wallet" },
  { key: "code", label: "Sign-in code (authentication)", vars: "{{1}} the code (Meta: authentication template, copy-code button)" },
  { key: "ticket", label: "Support reply (optional)", vars: "{{1}} name · {{2}} request number · {{3}} status · {{4}} link" },
  { key: "outage", label: "Outage in your area (optional)", vars: "{{1}} name · {{2}} what happened · {{3}} link" },
  { key: "restored", label: "Service back after an outage (optional)", vars: "{{1}} name · {{2}} link" },
];

/** WhatsApp for customer messages (administrators): provider, credentials, approved templates. */
function WhatsAppPanel({ canManage }: { canManage: boolean }) {
  const [v, setV] = useState<WaView | null>(null);
  const [form, setForm] = useState<{ provider: "meta" | "twilio" | ""; accessToken: string; phoneNumberId: string; language: string; accountSid: string; authToken: string; from: string; templates: Record<string, string>; testTo: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { void api<WaView>("/api/billing/whatsapp/settings").then((x) => { setV(x); setForm({ provider: x.provider ?? "", accessToken: "", phoneNumberId: x.meta.phoneNumberId, language: x.meta.language, accountSid: x.twilio.accountSid, authToken: "", from: x.twilio.from, templates: { ...x.templates } as Record<string, string>, testTo: "" }); }).catch(() => {}); }, []);
  if (!v || !form) return null;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const r = await api<WaView>("/api/billing/whatsapp/settings", { method: "PUT", body: JSON.stringify({
        provider: form.provider || null,
        ...(form.provider === "meta" ? { meta: { phoneNumberId: form.phoneNumberId, language: form.language, ...(form.accessToken ? { accessToken: form.accessToken } : {}) } } : {}),
        ...(form.provider === "twilio" ? { twilio: { accountSid: form.accountSid, from: form.from, ...(form.authToken ? { authToken: form.authToken } : {}) } } : {}),
        templates: form.templates, ...(form.testTo.trim() ? { testTo: form.testTo.trim() } : {}),
      }) });
      setV(r); setForm({ ...form, accessToken: "", authToken: "" }); setMsg(r.test ?? { ok: true, text: "Saved." });
    } catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to save." }); } finally { setBusy(false); }
  };
  const readyCount = Object.values(v.ready).filter(Boolean).length;
  return <section className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">CUSTOMER MESSAGES · WHATSAPP</span><h2><MessageCircle size={15} aria-hidden /> {v.provider ? `WhatsApp via ${v.provider === "meta" ? "Meta Cloud API" : "Twilio"} — ${readyCount} of ${WA_TEMPLATES.length} message types ready` : "WhatsApp not set up (e-mail is used)"}</h2></div></div>
    <p className="bill-lead">Reminders, receipts and sign-in codes go by WhatsApp to customers who agreed to it, else by e-mail. WhatsApp only delivers messages from templates it has approved: create the four required ones below (the others are optional) in your WhatsApp Business account (Meta Business Manager or Twilio Content), then enter their names.</p>
    {canManage && <form className="bill-wa" onSubmit={(e) => void save(e)}>
      <div className="bill-row">
        <label><span className="field-label">Provider</span><select className="select-input" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value as "meta" | "twilio" | "" })}><option value="">Not used</option><option value="meta">Meta WhatsApp Cloud API</option><option value="twilio">Twilio</option></select></label>
        {form.provider === "meta" && <>
          <label><span className="field-label">Phone number ID</span><input className="text-input nms-mono" value={form.phoneNumberId} onChange={(e) => setForm({ ...form, phoneNumberId: e.target.value })} /></label>
          <label><span className="field-label">Access token</span><input className="text-input" type="password" autoComplete="off" placeholder={v.meta.hasToken ? "saved — paste to replace" : "permanent system-user token"} value={form.accessToken} onChange={(e) => setForm({ ...form, accessToken: e.target.value })} /></label>
          <label><span className="field-label">Template language</span><input className="text-input" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} placeholder="en" /></label>
        </>}
        {form.provider === "twilio" && <>
          <label><span className="field-label">Account SID</span><input className="text-input nms-mono" value={form.accountSid} onChange={(e) => setForm({ ...form, accountSid: e.target.value })} /></label>
          <label><span className="field-label">Auth token</span><input className="text-input" type="password" autoComplete="off" placeholder={v.twilio.hasToken ? "saved — paste to replace" : ""} value={form.authToken} onChange={(e) => setForm({ ...form, authToken: e.target.value })} /></label>
          <label><span className="field-label">WhatsApp number</span><input className="text-input" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} placeholder="+234…" /></label>
        </>}
      </div>
      {form.provider && <div className="bill-wa-templates">{WA_TEMPLATES.map((tpl) => <label key={tpl.key}>
        <span className="field-label">{tpl.label} {v.ready[tpl.key] ? <CheckCircle2 size={11} className="tone-ok-ink" aria-label="ready" /> : null}</span>
        <input className="text-input nms-mono" placeholder={form.provider === "meta" ? "template name" : "content SID (HX…)"} value={form.templates[tpl.key] ?? ""} onChange={(e) => setForm({ ...form, templates: { ...form.templates, [tpl.key]: e.target.value } })} />
        <small className="nms-sub">{tpl.vars}</small></label>)}</div>}
      <div className="bill-row">
        {form.provider && <label><span className="field-label">Send a test message to (optional)</span><input className="text-input" value={form.testTo} onChange={(e) => setForm({ ...form, testTo: e.target.value })} placeholder="0803…" /></label>}
        <button type="submit" className="soft-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save{form.testTo ? " and test" : ""}</button>
      </div>
    </form>}
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
  </section>;
}

type DigestView = { enabled: boolean; at: string; toAdmins: boolean; groupIds: string[]; monthly: boolean; groups: Array<{ id: string; title: string }>; adminsConnected: number; telegramReady: boolean; timeZone: string };

/** Daily billing summary on Telegram (administrators). */
function DigestPanel() {
  const [v, setV] = useState<DigestView | null>(null);
  const [form, setForm] = useState<{ enabled: boolean; at: string; toAdmins: boolean; groupIds: string[]; monthly: boolean } | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const take = (x: DigestView) => { setV(x); setForm({ enabled: x.enabled, at: x.at, toAdmins: x.toAdmins, groupIds: x.groupIds, monthly: x.monthly }); };
  useEffect(() => { void api<DigestView>("/api/billing/digest").then(take).catch(() => {}); }, []);
  if (!v || !form) return null;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy("save"); setMsg(null);
    try { take(await api<DigestView>("/api/billing/digest", { method: "PUT", body: JSON.stringify(form) })); setMsg({ ok: true, text: form.enabled ? `Saved. The summary goes out daily at ${form.at}.` : "Saved. The daily summary is off." }); }
    catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to save." }); } finally { setBusy(""); }
  };
  const sendNow = async () => {
    setBusy("send"); setMsg(null);
    try { const r = await api<{ sent: number }>("/api/billing/digest", { method: "POST" }); setMsg({ ok: true, text: `Yesterday's summary sent to ${r.sent} Telegram chat${r.sent === 1 ? "" : "s"}.` }); }
    catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to send." }); } finally { setBusy(""); }
  };
  const who = [form.toAdmins ? `${v.adminsConnected} administrator${v.adminsConnected === 1 ? "" : "s"}` : null, form.groupIds.length ? `${form.groupIds.length} group${form.groupIds.length === 1 ? "" : "s"}` : null].filter(Boolean).join(" and ") || "nobody";
  return <section className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">MANAGEMENT · TELEGRAM</span><h2><MessageCircle size={15} aria-hidden /> {v.enabled ? `Daily summary at ${v.at} (${v.timeZone})` : "Daily billing summary is off"}</h2></div></div>
    <p className="bill-lead">Each morning: yesterday&apos;s payments, renewals, suspensions and reconnections, how many services are live, in grace or suspended, and anything that needs a person (circuit breaker, failed router actions, unmatched Paystack payments, support requests waiting).{" "}
      {!v.telegramReady ? "The Telegram bot is not set up on the server yet (TELEGRAM_BOT_TOKEN)." : "Administrators receive it once they connect Telegram under Network monitoring → Alerts → My alerts; groups are linked under Who is told."}</p>
    <form className="bill-wa" onSubmit={(e) => void save(e)}>
      <div className="bill-row">
        <label className="bill-check"><input id="digest-enabled" type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Send a daily summary</label>
        <label><span className="field-label">At</span><input id="digest-at" className="text-input" type="time" value={form.at} onChange={(e) => setForm({ ...form, at: e.target.value })} /></label>
        <label className="bill-check"><input id="digest-admins" type="checkbox" checked={form.toAdmins} onChange={(e) => setForm({ ...form, toAdmins: e.target.checked })} /> Administrators with Telegram ({v.adminsConnected})</label>
        <label className="bill-check"><input id="digest-monthly" type="checkbox" checked={form.monthly} onChange={(e) => setForm({ ...form, monthly: e.target.checked })} /> On the 1st, also last month&apos;s revenue</label>
      </div>
      {v.groups.length ? <div className="bill-days" role="group" aria-labelledby="digest-groups-label"><span className="field-label" id="digest-groups-label">Telegram groups</span>
        {v.groups.map((g) => <label key={g.id} className="bill-check"><input type="checkbox" checked={form.groupIds.includes(g.id)} onChange={(e) => setForm({ ...form, groupIds: e.target.checked ? [...form.groupIds, g.id] : form.groupIds.filter((x) => x !== g.id) })} /> {g.title}</label>)}</div>
        : <p className="nms-sub">No Telegram groups linked yet.</p>}
      <div className="bill-row">
        <small className="nms-sub">Goes to {who}.</small>
        <button type="submit" className="soft-button" disabled={!!busy}>{busy === "save" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button>
        <button type="button" className="text-action" disabled={!!busy || !v.telegramReady} onClick={() => void sendNow()}>{busy === "send" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Send yesterday&apos;s summary now</button>
      </div>
    </form>
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
  </section>;
}

const OUTAGE_CATEGORY_LABELS: Record<string, string> = { CABLE_DAMAGE: "Cable damage", POWER_FAILURE: "Power failure", EQUIPMENT_FAILURE: "Equipment failure", SERVICE_OUTAGE: "Service outage" };
type OutageView = { enabled: boolean; delayMinutes: number; quietFrom: string; quietTo: string; restored: boolean; categories: string[]; timeZone: string };

/** Automatic outage notices to the customers attached to an incident (docs/p9-billing.md §21). */
function OutagePanel({ canManage }: { canManage: boolean }) {
  const [v, setV] = useState<OutageView | null>(null);
  const [form, setForm] = useState<Omit<OutageView, "timeZone"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const take = (x: OutageView) => { setV(x); const { timeZone: _tz, ...rest } = x; void _tz; setForm(rest); };
  useEffect(() => { void api<OutageView>("/api/billing/outage").then(take).catch(() => {}); }, []);
  if (!v || !form) return null;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try { take(await api<OutageView>("/api/billing/outage", { method: "PUT", body: JSON.stringify(form) })); setMsg({ ok: true, text: "Saved." }); }
    catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to save." }); } finally { setBusy(false); }
  };
  return <section className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">CUSTOMER MESSAGES · OUTAGES</span><h2><ShieldAlert size={15} aria-hidden /> {v.enabled ? `Outage notices on: after ${v.delayMinutes} min, not ${v.quietFrom}–${v.quietTo}` : "Automatic outage notices are off"}</h2></div></div>
    <p className="bill-lead">When an outage incident has affected customers attached (for example opened from a port-down alarm&apos;s fibre impact), they are told that you know about the problem and are working on it, and told again when it is fixed. WhatsApp to customers who agreed (templates &quot;outage&quot; and &quot;restored&quot;), otherwise e-mail. Staff can also press <strong>Notify now</strong> on an incident, or turn it off for one incident.</p>
    {canManage && <form className="bill-wa" onSubmit={(e) => void save(e)}>
      <div className="bill-row">
        <label className="bill-check"><input id="outage-enabled" type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Tell affected customers automatically</label>
        <label><span className="field-label">When still open after (minutes)</span><input id="outage-delay" className="text-input" type="number" min={0} max={1440} value={form.delayMinutes} onChange={(e) => setForm({ ...form, delayMinutes: Number(e.target.value) })} /></label>
        <label><span className="field-label">Quiet from</span><input id="outage-quiet-from" className="text-input" type="time" value={form.quietFrom} onChange={(e) => setForm({ ...form, quietFrom: e.target.value })} /></label>
        <label><span className="field-label">Quiet until</span><input id="outage-quiet-to" className="text-input" type="time" value={form.quietTo} onChange={(e) => setForm({ ...form, quietTo: e.target.value })} /></label>
        <label className="bill-check"><input id="outage-restored" type="checkbox" checked={form.restored} onChange={(e) => setForm({ ...form, restored: e.target.checked })} /> Tell them when it is fixed</label>
      </div>
      <div className="bill-days" role="group" aria-labelledby="outage-cats-label"><span className="field-label" id="outage-cats-label">For incidents of type</span>
        {Object.entries(OUTAGE_CATEGORY_LABELS).map(([key, label]) => <label key={key} className="bill-check"><input type="checkbox" checked={form.categories.includes(key)} onChange={(e) => setForm({ ...form, categories: e.target.checked ? [...form.categories, key] : form.categories.filter((c) => c !== key) })} /> {label}</label>)}</div>
      <div className="bill-row"><small className="nms-sub">Times are {v.timeZone}. Notices due in quiet hours wait until morning, and are dropped if the problem is fixed by then.</small>
        <button type="submit" className="soft-button" disabled={busy || !form.categories.length}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button></div>
    </form>}
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
  </section>;
}

type ContactView = { supportPhone: string | null; supportEmail: string | null };

/** Support phone and e-mail shown to customers on their page and on the "service paused" page. */
function SupportContactPanel({ canManage }: { canManage: boolean }) {
  const [v, setV] = useState<ContactView | null>(null);
  const [form, setForm] = useState({ supportPhone: "", supportEmail: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { void api<ContactView>("/api/billing/contact").then((x) => { setV(x); setForm({ supportPhone: x.supportPhone ?? "", supportEmail: x.supportEmail ?? "" }); }).catch(() => {}); }, []);
  if (!v) return null;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try { const r = await api<ContactView>("/api/billing/contact", { method: "PUT", body: JSON.stringify(form) }); setV(r); setMsg({ ok: true, text: "Saved. Customers see it on their page and on the service paused page." }); }
    catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to save." }); } finally { setBusy(false); }
  };
  return <section className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">CUSTOMER PAGES · SUPPORT CONTACT</span><h2>{v.supportPhone || v.supportEmail ? `Customers are told: ${[v.supportPhone, v.supportEmail].filter(Boolean).join(" · ")}` : "No support contact shown to customers"}</h2></div></div>
    <p className="bill-lead">Shown on the customer page and on the &quot;service paused&quot; page, so customers know whom to call. Leave a field empty to hide it.</p>
    {canManage && <form className="bill-row" onSubmit={(e) => void save(e)}>
      <label><span className="field-label">Support phone</span><input id="support-phone" className="text-input" value={form.supportPhone} onChange={(e) => setForm({ ...form, supportPhone: e.target.value })} placeholder="0700 000 0000" /></label>
      <label><span className="field-label">Support e-mail</span><input id="support-email" className="text-input" type="email" value={form.supportEmail} onChange={(e) => setForm({ ...form, supportEmail: e.target.value })} placeholder="support@…" /></label>
      <button type="submit" className="soft-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save contact</button>
    </form>}
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
  </section>;
}

/** Phone, e-mail and WhatsApp consent of a customer (staff; audited). */
function ContactForCustomer({ wallet, canOperate, onChanged }: { wallet: Wallet; canOperate: boolean; onChanged: () => Promise<unknown> }) {
  const [form, setForm] = useState<{ phone: string; email: string; whatsappOptIn: boolean; note: string } | null>(null);
  const [error, setError] = useState("");
  const c = wallet.customer;
  if (!form) return <p className="bill-contact">{c.phone ?? "no phone"} · {c.email ?? "no e-mail"} · Telegram {c.telegramChatId ? "connected" : "not connected"} · WhatsApp {c.whatsappOptIn ? "agreed" : "not agreed"}{canOperate && <> · <button type="button" className="text-action" onClick={() => setForm({ phone: c.phone ?? "", email: c.email ?? "", whatsappOptIn: c.whatsappOptIn, note: "" })}>Edit contact</button></>}</p>;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError("");
    try { await api(`/api/billing/customers/${c.id}`, { method: "PATCH", body: JSON.stringify({ phone: form.phone.trim() || null, email: form.email.trim(), whatsappOptIn: form.whatsappOptIn, ...(form.note.trim() ? { note: form.note.trim() } : {}) }) }); setForm(null); await onChanged(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); }
  };
  return <form className="bill-change" onSubmit={(e) => void save(e)}>
    <input className="text-input" placeholder="Phone (0803…)" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} aria-label="Phone" />
    <input className="text-input" type="email" placeholder="E-mail" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} aria-label="E-mail" />
    <label className="bill-check"><input type="checkbox" checked={form.whatsappOptIn} onChange={(e) => setForm({ ...form, whatsappOptIn: e.target.checked })} /> Agreed to WhatsApp messages</label>
    <input className="text-input" placeholder="How they agreed (e.g. sign-up form, call on 24 Nov)" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} aria-label="Note" />
    <button type="submit" className="primary-button">Save</button><button type="button" className="text-action" onClick={() => setForm(null)}>Cancel</button>
    {error && <small className="form-error">{error}</small>}
  </form>;
}

type DocDetails = { organization: string; legalName: string; address: string; phone: string; email: string; taxId: string; rcNumber: string; bankDetails: string; footer: string; invoicePrefix: string; receiptPrefix: string;
  /** Automatic e-mailing: since when (null = off; "new" = just ticked, not saved yet). */
  emailReceiptsFrom: string | null; emailInvoicesFrom: string | null; emailReady: boolean; emailFrom: string | null };
type DocText = Exclude<keyof DocDetails, "emailReceiptsFrom" | "emailInvoicesFrom" | "emailReady" | "emailFrom">;

/** What invoices, receipts and statements show about the organization (T9; administrators edit). */
function DocumentDetailsPanel({ canManage }: { canManage: boolean }) {
  const [d, setD] = useState<DocDetails | null>(null);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { void api<DocDetails>("/api/billing/documents").then(setD).catch(() => {}); }, []);
  if (!d) return null;
  const field = (k: DocText, label: string, o: { area?: boolean; max?: number; placeholder?: string } = {}) => <label className={o.area ? "bill-wide" : ""}><span className="field-label">{label}</span>
    {o.area ? <textarea className="text-input" rows={2} maxLength={o.max ?? 300} value={d[k]} disabled={!canManage} placeholder={o.placeholder} onChange={(e) => setD({ ...d, [k]: e.target.value })} />
      : <input className="text-input" maxLength={o.max ?? 120} value={d[k]} disabled={!canManage} placeholder={o.placeholder} onChange={(e) => setD({ ...d, [k]: e.target.value })} />}</label>;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setMsg(null);
    const { organization: _o, emailReady: _r, emailFrom: _f, emailReceiptsFrom, emailInvoicesFrom, ...details } = d; void _o; void _r; void _f;
    // Switching e-mailing on starts messages to real customers: say so first.
    const turningOn = [emailReceiptsFrom === "new" && "receipts", emailInvoicesFrom === "new" && "invoices"].filter(Boolean);
    if (turningOn.length && !window.confirm(`From now on, every new ${turningOn.join(" and ")} will be e-mailed to the customer (PDF attached), by the billing worker. Older documents are not sent. Turn it on?`)) return;
    try {
      const saved = await api<Partial<DocDetails>>("/api/billing/documents", { method: "PUT", body: JSON.stringify({ ...details, emailReceipts: !!emailReceiptsFrom, emailInvoices: !!emailInvoicesFrom }) });
      setD({ ...d, ...saved });
      setMsg({ ok: true, text: "Saved. New and old documents show these details." });
    }
    catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to save." }); }
  };
  return <section className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">INVOICES · RECEIPTS · STATEMENTS</span><h2>{d.legalName || d.taxId ? `Documents show ${d.legalName || d.organization}${d.taxId ? ` · TIN ${d.taxId}` : ""}` : "Company details not set on documents"}</h2></div>
      <button type="button" className="text-action" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Close" : "Edit"}</button></div>
    {!open && <p className="nms-sub">{d.emailReceiptsFrom || d.emailInvoicesFrom ? `E-mailed to customers automatically: ${[d.emailReceiptsFrom && "receipts", d.emailInvoicesFrom && "invoices"].filter(Boolean).join(" and ")}.` : "Not e-mailed automatically."}</p>}
    {open && <form className="bill-form" onSubmit={(e) => void save(e)}>
      <p className="nms-sub">Printed on every invoice (renewals, installation, equipment), receipt (payments) and statement, as PDF for staff and on the customer page.</p>
      <div className="bill-row">
        {field("legalName", "Company name", { placeholder: d.organization })}{field("taxId", "TIN", { max: 40 })}{field("rcNumber", "RC number", { max: 40 })}
        {field("phone", "Phone", { max: 60 })}{field("email", "E-mail")}
        {field("invoicePrefix", "Invoice prefix", { max: 8 })}{field("receiptPrefix", "Receipt prefix", { max: 8 })}
      </div>
      <div className="bill-row">{field("address", "Address", { area: true })}{field("bankDetails", "Bank details for transfers", { area: true, placeholder: "Bank, account name, account number" })}{field("footer", "Footer note", { area: true })}</div>
      <fieldset className="bill-email">
        <legend className="field-label"><Mail size={12} aria-hidden /> E-mail them to customers automatically (PDF attached)</legend>
        {!d.emailReady && <p className="form-error">E-mail is not set up on this server (the SMTP settings), so nothing would be sent. Staff can still download documents.</p>}
        <label className="bill-check"><input type="checkbox" checked={!!d.emailReceiptsFrom} disabled={!canManage} onChange={(e) => setD({ ...d, emailReceiptsFrom: e.target.checked ? d.emailReceiptsFrom ?? "new" : null })} />
          <span>Receipts, when a payment comes in{d.emailReceiptsFrom && d.emailReceiptsFrom !== "new" ? ` (on since ${when(d.emailReceiptsFrom)})` : ""}</span></label>
        <label className="bill-check"><input type="checkbox" checked={!!d.emailInvoicesFrom} disabled={!canManage} onChange={(e) => setD({ ...d, emailInvoicesFrom: e.target.checked ? d.emailInvoicesFrom ?? "new" : null })} />
          <span>Invoices: renewals, installation, equipment and other charges{d.emailInvoicesFrom && d.emailInvoicesFrom !== "new" ? ` (on since ${when(d.emailInvoicesFrom)})` : ""}</span></label>
        <p className="nms-sub">Only documents made after you switch this on are e-mailed, once each; older ones never are. Customers without an e-mail address are skipped (shown on their wallet). Sent by the billing worker from {d.emailFrom ?? "the server's address"}; replies go to the e-mail above. Any single document can also be e-mailed from the customer&apos;s wallet.</p>
      </fieldset>
      {canManage && <button type="submit" className="soft-button">Save details</button>}
      {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
    </form>}
  </section>;
}
