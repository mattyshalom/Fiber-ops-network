"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Banknote, CheckCircle2, LoaderCircle, Play, ShieldAlert, ShieldCheck, X } from "lucide-react";

/**
 * Billing cycle screens (docs/p9-billing.md §4, §6, slice B3): the mode (dry
 * run / live) and settings, run reports, and a customer's wallet.
 */

type Settings = { mode: "DRY_RUN" | "LIVE"; graceDays: number; suspendFrom: string; suspendTo: string; suspendDays: number[]; breakerPercent: number; breakerMinimum: number; reminderDays: number[]; timeZone: string };
type RunSummary = Record<string, number>;
type Run = { id: string; mode: string; trigger: string; startedAt: string; finishedAt: string | null; tripped: boolean; summary: RunSummary };
type Item = { subscriptionId: string; customer: string; plan: string; step: string; detail: string; applied: boolean };
type Wallet = {
  customer: { id: string; accountRef: string; name: string; email: string | null; phone: string | null }; balanceKobo: number;
  entries: Array<{ id: string; kind: string; amountKobo: number; description: string; reference: string | null; method: string | null; createdAt: string }>;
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

    {canManage && <form className="bill-form" onSubmit={(e) => { e.preventDefault(); void save({ graceDays: draft.graceDays, suspendFrom: draft.suspendFrom, suspendTo: draft.suspendTo, suspendDays: draft.suspendDays, breakerPercent: draft.breakerPercent, breakerMinimum: draft.breakerMinimum, reminderDays: draft.reminderDays }, "settings"); }}>
      <div className="bill-row">
        <label><span className="field-label">Grace days (new subscribers)</span><input className="text-input" type="number" min={0} max={30} value={draft.graceDays} onChange={(e) => setDraft({ ...draft, graceDays: Number(e.target.value) })} /></label>
        <label><span className="field-label">Suspend from</span><input className="text-input" type="time" value={draft.suspendFrom} onChange={(e) => setDraft({ ...draft, suspendFrom: e.target.value })} /></label>
        <label><span className="field-label">Suspend until</span><input className="text-input" type="time" value={draft.suspendTo} onChange={(e) => setDraft({ ...draft, suspendTo: e.target.value })} /></label>
        <label><span className="field-label">Breaker: more than %</span><input className="text-input" type="number" min={0.5} max={100} step={0.5} value={draft.breakerPercent} onChange={(e) => setDraft({ ...draft, breakerPercent: Number(e.target.value) })} /></label>
        <label><span className="field-label">…and more than</span><input className="text-input" type="number" min={1} value={draft.breakerMinimum} onChange={(e) => setDraft({ ...draft, breakerMinimum: Number(e.target.value) })} /></label>
      </div>
      <div className="bill-row">
        <div className="bill-days" role="group" aria-labelledby="bill-days-label"><span className="field-label" id="bill-days-label">Suspension days</span>{DAYS.map((d, i) => <label key={d} className="bill-check"><input type="checkbox" checked={draft.suspendDays.includes(i)} onChange={(e) => setDraft({ ...draft, suspendDays: e.target.checked ? [...draft.suspendDays, i].sort() : draft.suspendDays.filter((x) => x !== i) })} /> {d}</label>)}</div>
        <button type="submit" className="soft-button" disabled={!!busy}>{busy === "settings" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save settings</button>
        <button type="button" className="primary-button" disabled={!!busy} onClick={() => void runNow()}>{busy === "run" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Play size={13} aria-hidden />} Run now ({liveMode ? "live" : "dry run"})</button>
      </div>
    </form>}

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

/** A customer's wallet on the subscriber page: balance, record a payment, adjust, statement, messages. */
export function WalletPanel({ customerId, canOperate, canManage, onChanged }: { customerId: string; canOperate: boolean; canManage: boolean; onChanged: () => Promise<unknown> }) {
  const [w, setW] = useState<Wallet | null>(null);
  const [form, setForm] = useState<{ type: "payment" | "adjust"; amount: string; method: string; reference: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(() => api<Wallet>(`/api/billing/customers/${customerId}/wallet`).then(setW).catch((e) => setError(e instanceof Error ? e.message : "Unable to load the wallet.")), [customerId]);
  useEffect(() => { void load(); }, [load]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setBusy(true); setError(""); setNotice("");
    const amountKobo = Math.round(Number(form.amount) * 100);
    try {
      const r = form.type === "payment"
        ? await api<{ duplicate: boolean; balanceKobo: number; run: { mode: string; items: Item[] } | null }>(`/api/billing/customers/${customerId}/payments`, { method: "POST", body: JSON.stringify({ amountKobo, method: form.method, ...(form.reference.trim() ? { reference: form.reference.trim() } : {}), ...(form.note.trim() ? { note: form.note.trim() } : {}) }) })
        : await api<{ balanceKobo: number; run: { mode: string; items: Item[] } | null; duplicate?: boolean }>(`/api/billing/customers/${customerId}/adjustments`, { method: "POST", body: JSON.stringify({ amountKobo, reason: form.note.trim() }) });
      const done = r.run?.items.filter((i) => i.applied).map((i) => `${STEP[i.step] ?? i.step}: ${i.plan}`) ?? [];
      setNotice(r.duplicate ? "That reference was already recorded; nothing changed." : `Recorded. Balance ${naira(r.balanceKobo)}.${r.run?.mode === "DRY_RUN" ? " Billing is in dry run, so nothing was renewed." : done.length ? ` ${done.join("; ")}.` : ""}`);
      setForm(null); await Promise.all([load(), onChanged()]);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setBusy(false); }
  };
  if (!w) return <section>{error ? <div className="form-error">{error}</div> : <p className="nms-sub">Loading wallet…</p>}</section>;
  return <section className="bill-wallet">
    <div className="bill-wallet-head"><div><span className="field-label">Wallet</span><strong className={w.balanceKobo < 0 ? "tone-bad-ink" : ""}>{naira(w.balanceKobo)}</strong></div>
      {canOperate && !form && <button type="button" className="soft-button" onClick={() => setForm({ type: "payment", amount: "", method: "TRANSFER", reference: "", note: "" })}><Banknote size={13} aria-hidden /> Record payment</button>}
      {canManage && !form && <button type="button" className="text-action" onClick={() => setForm({ type: "adjust", amount: "", method: "", reference: "", note: "" })}>Adjust…</button>}
      {!w.customer.email && <small className="nms-sub">No e-mail address: reminders cannot be sent yet.</small>}
    </div>
    {form && <form className="bill-change" onSubmit={(e) => void submit(e)}>
      <strong>{form.type === "payment" ? "Payment received" : "Credit (+) or debit (−)"}</strong>
      <input className="text-input" type="number" step="0.01" placeholder="Amount (₦)" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} aria-label="Amount in naira" />
      {form.type === "payment" && <>
        <select className="select-input" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })} aria-label="How it was paid"><option value="TRANSFER">Bank transfer</option><option value="CASH">Cash</option><option value="POS">POS</option><option value="OTHER">Other</option></select>
        <input className="text-input" placeholder="Reference (teller, receipt no.)" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
      </>}
      <input className="text-input" placeholder={form.type === "payment" ? "Note (optional)" : "Reason (kept on the statement)"} required={form.type === "adjust"} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
      <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button>
      <button type="button" className="text-action" onClick={() => setForm(null)}>Cancel</button>
    </form>}
    {notice && <p className="bill-notice" role="status"><CheckCircle2 size={12} aria-hidden /> {notice}</p>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {w.entries.length > 0 && <div className="table-wrap"><table className="data-table compact"><thead><tr><th>When</th><th>What</th><th className="num">Amount</th></tr></thead>
      <tbody>{w.entries.slice(0, 12).map((e) => <tr key={e.id}><td>{when(e.createdAt)}</td><td>{e.description}{e.reference ? <small className="nms-sub">{e.reference}</small> : null}</td><td className={`num ${e.amountKobo < 0 ? "" : "tone-ok-ink"}`}>{e.amountKobo > 0 ? "+" : ""}{naira(e.amountKobo)}</td></tr>)}</tbody></table></div>}
    {w.notices.length > 0 && <ul className="bill-list">{w.notices.slice(0, 8).map((n) => <li key={n.id}><time>{when(n.createdAt)}</time> {NOTICE[n.kind] ?? n.kind}: {n.status === "SENT" ? `e-mailed` : n.status === "NO_CHANNEL" ? <span className="nms-sub">not sent — {n.lastError}</span> : n.status === "FAILED" ? <span className="tone-bad-ink">failed — {n.lastError}</span> : "queued"}</li>)}</ul>}
  </section>;
}
