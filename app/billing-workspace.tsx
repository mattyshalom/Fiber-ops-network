"use client";

import { BillingReports } from "@/app/billing-reports";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { BillingCycle, MoneyRights, naira, WalletPanel } from "@/app/billing-cycle";
import { SupportQueue } from "@/app/billing-support";
import { BillingImport } from "@/app/billing-import";
import { CheckCircle2, CircleDot, CirclePause, Clock, Copy, KeyRound, LoaderCircle, Plug, Plus, RefreshCw, Router, Search, ShieldCheck, Unplug, Wifi, WifiOff, X, XCircle } from "lucide-react";

/**
 * Subscribers, plans and RADIUS routers (docs/p9-billing.md, slice B1).
 * Subscribers authenticate by PPPoE through FreeRADIUS, which reads this
 * app's database; status and plan decide what the router is told. Until B2,
 * a change reaches the customer when their router next connects.
 */

type Status = "PENDING" | "ACTIVE" | "GRACE" | "SUSPENDED" | "TERMINATED";
type Plan = { id: string; name: string; downloadKbps: number; uploadKbps: number; priceKobo: number; vatPercent: number; vatInclusive: boolean; active: boolean; subscribers: number };
type Nas = { id: string; name: string; ipAddress: string; secretHint: string; coaPort: number; apiUrl: string | null; apiUser: string | null; hasApiPassword: boolean; apiInsecureTls: boolean };
type RouterResult = { kind: string; status: "PENDING" | "DONE" | "FAILED"; result: string | null; lastError: string | null };
type Action = RouterResult & { id: string; reason: string | null; attempts: number; createdAt: string; doneAt: string | null; nextAttemptAt: string };
type Customer = { id: string; accountRef: string; name: string; phone: string | null; status: string; services: number };
type Sub = {
  id: string; accessType: "PPPOE" | "STATIC"; username: string | null; staticIp: string | null; status: Status; statusChangedAt: string; paidUntil: string | null; graceDays: number; neverSuspend: boolean; notes: string | null; createdAt: string;
  customer: { id: string; accountRef: string; name: string; phone: string | null }; plan: { id: string; name: string; downloadKbps: number; uploadKbps: number; priceKobo: number }; nas: { id: string; name: string; ipAddress: string } | null;
  online: { ip: string | null; nas: string; since: string } | null; usageThisMonth?: { down: number; up: number } | null; balanceKobo?: number;
};
type Detail = Sub & {
  events: Array<{ id: string; kind: string; fromStatus: Status | null; toStatus: Status | null; reason: string | null; at: string; actor: string | null }>;
  sessions: Array<{ start: string | null; stop: string | null; ip: string | null; nas: string; down: number; up: number; cause: string | null }>;
  logins: Array<{ at: string; reply: string }>;
  actions: Action[];
  /** The customer's ONT on an OLT (docs/p7-nms.md §26–27). */
  ont?: { olt: string; port: string | null; ontId: number; serial: string | null; status: string; since: string; cause: string | null; rxDbm: number | null; lightAt: string | null } | null;
};
const ACTION_TEXT: Record<string, string> = { DISCONNECT: "Disconnect", COA: "Speed change", STATIC_SUSPEND: "Block static IP", STATIC_RESTORE: "Unblock static IP" };
/** What the routers did, in one line for a notice. */
function routerNotice(router: RouterResult[] | undefined) {
  if (!router?.length) return "Saved.";
  return router.map((r) => r.status === "DONE" ? `Router: ${r.result}.` : r.status === "FAILED" ? `Router: gave up — ${r.lastError}` : `Router has not confirmed yet (${r.lastError ?? "waiting"}); retrying automatically.`).join(" ");
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}
const speed = (kbps: number) => (kbps >= 1000 ? `${+(kbps / 1000).toFixed(kbps % 1000 ? 1 : 0)} Mb/s` : `${kbps} kb/s`);
const bytes = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.round(b / 1e3)} kB`);
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "—");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const STATUS: Record<Status, { label: string; tone: string; Icon: typeof CheckCircle2 }> = {
  PENDING: { label: "Not active yet", tone: "none", Icon: Clock },
  ACTIVE: { label: "Active", tone: "ok", Icon: CheckCircle2 },
  GRACE: { label: "Grace period", tone: "warn", Icon: CircleDot },
  SUSPENDED: { label: "Suspended", tone: "bad", Icon: CirclePause },
  TERMINATED: { label: "Terminated", tone: "none", Icon: XCircle },
};
function StatusPill({ status }: { status: Status }) {
  const s = STATUS[status];
  return <span className={`bill-status tone-${s.tone}`}><s.Icon size={11} aria-hidden /> {s.label}</span>;
}
function CopyText({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="text-action" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }} aria-label={`Copy ${label}`}><Copy size={11} aria-hidden /> {done ? "Copied" : "Copy"}</button>;
}

export function BillingWorkspace({ canOperate, canManage, canReply = canOperate, canPay = canOperate, canFinance = canManage, financeOnly = false }: { canOperate: boolean; canManage: boolean; canReply?: boolean; canPay?: boolean; canFinance?: boolean; /** Accounts staff: the money tabs only (customers' accounts, billing cycle, reports, plans). */ financeOnly?: boolean }) {
  const [tab, setTab] = useState<"subs" | "support" | "cycle" | "reports" | "plans" | "nas" | "import">("subs");
  const [plans, setPlans] = useState<Plan[]>([]);
  const [nas, setNas] = useState<Nas[]>([]);
  const loadRefs = useCallback(async () => { const [p, n] = await Promise.all([api<Plan[]>("/api/billing/plans"), api<Nas[]>("/api/billing/nas")]); setPlans(p); setNas(n); }, []);
  useEffect(() => { void loadRefs().catch(() => {}); }, [loadRefs]);
  return <MoneyRights.Provider value={{ pay: canPay, finance: canFinance }}><div className="bill-workspace">
    {financeOnly
      ? <div className="workspace-title"><span className="eyebrow">FINANCE · CUSTOMERS</span><h1>Customer accounts</h1>
        <p className="bill-lead">Each customer&apos;s services, wallet, invoices and receipts; the billing cycle; revenue reports; and plan prices.</p></div>
      : <div className="workspace-title"><span className="eyebrow">SUBSCRIBERS · RADIUS · BILLING</span><h1>Subscribers</h1>
        <p className="bill-lead">PPPoE customers log in through RADIUS; their status and plan decide what the router gives them.</p></div>}
    <div className="bill-tabs" role="tablist">
      {(financeOnly
        ? [["subs", "Customers"], ["cycle", "Billing cycle"], ["reports", "Revenue report"], ["plans", "Plans and prices"]] as const
        : [["subs", "Subscribers"], ["support", "Support"], ["cycle", "Billing cycle"], ...(canFinance ? [["reports", "Reports"] as const] : []), ["plans", "Plans"], ["nas", "RADIUS routers"], ...(canManage ? [["import", "Import & switch-over"] as const] : [])] as const).map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={`nms-chip ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{label}</button>)}
    </div>
    {tab === "subs" && <Subscribers plans={plans} nas={nas} canOperate={canOperate} canManage={canManage} />}
    {tab === "support" && <SupportQueue canReply={canReply} />}
    {tab === "cycle" && <BillingCycle canManage={canManage} />}
    {tab === "import" && canManage && <BillingImport nas={nas} />}
    {tab === "reports" && canFinance && <BillingReports />}
    {tab === "plans" && <Plans plans={plans} canManage={canManage} onChanged={loadRefs} />}
    {tab === "nas" && <Routers nas={nas} canManage={canManage} onChanged={loadRefs} />}
  </div></MoneyRights.Provider>;
}

// ---------------------------------------------------------------------------
// Subscribers
// ---------------------------------------------------------------------------

function Subscribers({ plans, nas, canOperate, canManage }: { plans: Plan[]; nas: Nas[]; canOperate: boolean; canManage: boolean }) {
  const [data, setData] = useState<{ subscriptions: Sub[]; counts: Partial<Record<Status, number>>; onlineNow: number } | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ username: string; password: string } | null>(null);
  const load = useCallback(() => api<NonNullable<typeof data>>(`/api/billing/subscriptions?q=${encodeURIComponent(q)}&status=${status}`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e instanceof Error ? e.message : "Unable to load subscribers.")), [q, status]);
  useEffect(() => { const t = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000); return () => clearInterval(t); }, [load]);

  const c = data?.counts ?? {};
  return <section className="panel ops-panel">
    <div className="bill-tiles">
      {(["ACTIVE", "GRACE", "SUSPENDED", "PENDING"] as Status[]).map((s) => <button key={s} type="button" className={`bill-tile tone-${STATUS[s].tone} ${status === s ? "active" : ""}`} onClick={() => setStatus(status === s ? "" : s)} aria-pressed={status === s}>
        <span>{STATUS[s].label}</span><strong>{c[s] ?? 0}</strong></button>)}
      <div className="bill-tile tone-ok"><span><Wifi size={12} aria-hidden /> Online now</span><strong>{data?.onlineNow ?? "—"}</strong></div>
    </div>
    <div className="bill-toolbar">
      <label className="nms-search"><Search size={13} aria-hidden /><input className="text-input" placeholder="Account, name, phone, user name or IP" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search subscribers" /></label>
      {canOperate && <button type="button" className="primary-button" onClick={() => setAdding(true)} disabled={!plans.some((p) => p.active)} title={plans.some((p) => p.active) ? undefined : "Add a plan first"}><Plus size={14} aria-hidden /> Add subscriber</button>}
    </div>
    {secret && <PasswordNotice username={secret.username} password={secret.password} onClose={() => setSecret(null)} />}
    {adding && <AddSubscriber plans={plans.filter((p) => p.active)} nas={nas} onClose={() => setAdding(false)} onCreated={async (r) => { setAdding(false); if (r.password && r.subscription.username) setSecret({ username: r.subscription.username, password: r.password }); await load(); setOpenId(r.subscription.id); }} />}
    {error && <div className="form-error" role="alert">{error}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading subscribers…</div>
      : !data.subscriptions.length ? <div className="ops-empty">{q || status ? "No subscribers match." : plans.length ? "No subscribers yet. Add the first one." : "Start with a plan (Plans tab) and a RADIUS router, then add subscribers."}</div>
      : <div className="table-wrap"><table className="data-table bill-table">
        <thead><tr><th>Customer</th><th>Plan</th><th>Login</th><th>Status</th><th>Paid until</th><th className="num">Wallet</th><th>Online</th><th className="num">Data this month</th></tr></thead>
        <tbody>{data.subscriptions.map((s) => <tr key={s.id} className={openId === s.id ? "selected" : ""} onClick={() => setOpenId(openId === s.id ? null : s.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setOpenId(openId === s.id ? null : s.id); }}>
          <td><strong>{s.customer.name}</strong><small className="nms-sub">{s.customer.accountRef}{s.neverSuspend ? " · never suspended" : ""}</small></td>
          <td>{s.plan.name}<small className="nms-sub">{speed(s.plan.downloadKbps)} · {naira(s.plan.priceKobo)}/month</small></td>
          <td className="nms-mono">{s.accessType === "PPPOE" ? s.username : `static ${s.staticIp}`}</td>
          <td><StatusPill status={s.status} /></td>
          <td>{day(s.paidUntil)}</td>
          <td className={`num ${(s.balanceKobo ?? 0) < 0 ? "tone-bad-ink" : ""}`}>{s.balanceKobo !== undefined ? naira(s.balanceKobo) : "—"}</td>
          <td>{s.online ? <span className="bill-online"><Wifi size={11} aria-hidden /> {s.online.ip ?? "online"}<small className="nms-sub">since {when(s.online.since)}</small></span> : s.accessType === "PPPOE" ? <span className="bill-offline"><WifiOff size={11} aria-hidden /> offline</span> : <span className="nms-sub">—</span>}</td>
          <td className="num">{s.usageThisMonth ? `↓ ${bytes(s.usageThisMonth.down)} · ↑ ${bytes(s.usageThisMonth.up)}` : "—"}</td>
        </tr>)}</tbody>
      </table></div>}
    {openId && <SubscriberDetail id={openId} plans={plans.filter((p) => p.active)} nas={nas} canOperate={canOperate} canManage={canManage} onClose={() => setOpenId(null)} onChanged={load} onPassword={(username, password) => setSecret({ username, password })} />}
  </section>;
}

function PasswordNotice({ username, password, onClose }: { username: string; password: string; onClose: () => void }) {
  return <div className="bill-secret" role="status">
    <KeyRound size={16} aria-hidden />
    <div><strong>PPPoE login for the customer&apos;s router — shown only now</strong>
      <p>User name <code>{username}</code> <CopyText text={username} label="user name" /> · Password <code>{password}</code> <CopyText text={password} label="password" /></p>
      <small>Only a hash is kept, so it cannot be shown again (reset it to issue a new one). Enter both on the ONT/router&apos;s PPPoE settings.</small></div>
    <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={13} /></button>
  </div>;
}

function AddSubscriber({ plans, nas, onClose, onCreated }: { plans: Plan[]; nas: Nas[]; onClose: () => void; onCreated: (r: { subscription: Sub; password: string | null; router?: RouterResult[] }) => Promise<void> }) {
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Customer[] | null>(null);
  const [newCustomer, setNewCustomer] = useState<{ accountRef: string; name: string; phone: string; email: string; whatsappOptIn: boolean } | null>(null);
  const [form, setForm] = useState({ planId: plans[0]?.id ?? "", accessType: "PPPOE" as "PPPOE" | "STATIC", username: "", staticIp: "", nasId: nas[0]?.id ?? "", status: "ACTIVE" as "PENDING" | "ACTIVE", paidUntil: "", neverSuspend: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (customer || newCustomer) return;
    const t = setTimeout(() => { api<Customer[]>(`/api/billing/customers?q=${encodeURIComponent(q.trim())}`).then(setFound).catch(() => setFound([])); }, q ? 200 : 0);
    return () => clearTimeout(t);
  }, [q, customer, newCustomer]);

  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      let who = customer;
      if (!who && newCustomer) who = await api<Customer>("/api/billing/customers", { method: "POST", body: JSON.stringify(newCustomer) });
      if (!who) throw new Error("Choose or add the customer.");
      setCustomer(who); setNewCustomer(null);
      const r = await api<{ subscription: Sub; password: string | null; router?: RouterResult[] }>("/api/billing/subscriptions", { method: "POST", body: JSON.stringify({
        customerId: who.id, planId: form.planId, accessType: form.accessType, status: form.status, neverSuspend: form.neverSuspend,
        ...(form.accessType === "PPPOE" && form.username.trim() ? { username: form.username.trim() } : {}),
        staticIp: form.staticIp.trim() || null, nasId: form.nasId || null, paidUntil: form.paidUntil ? new Date(`${form.paidUntil}T23:59:59`).toISOString() : null,
      }) });
      await onCreated(r);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to add the subscriber."); } finally { setBusy(false); }
  };
  return <form className="bill-form" onSubmit={(e) => void submit(e)}>
    <div className="bill-form-head"><strong>New subscriber</strong><button type="button" className="icon-button small" aria-label="Cancel" onClick={onClose}><X size={13} /></button></div>
    <fieldset><legend className="field-label">Customer</legend>
      {customer ? <p className="bill-picked">{customer.accountRef} · {customer.name} <button type="button" className="text-action" onClick={() => setCustomer(null)}>Change</button></p>
        : newCustomer ? <div className="bill-row">
            <label><span className="field-label">Account number</span><input className="text-input" required value={newCustomer.accountRef} onChange={(e) => setNewCustomer({ ...newCustomer, accountRef: e.target.value })} /></label>
            <label><span className="field-label">Name</span><input className="text-input" required value={newCustomer.name} onChange={(e) => setNewCustomer({ ...newCustomer, name: e.target.value })} /></label>
            <label><span className="field-label">Phone</span><input className="text-input" value={newCustomer.phone} onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })} /></label>
            <label><span className="field-label">E-mail (reminders, receipts)</span><input className="text-input" type="email" value={newCustomer.email} onChange={(e) => setNewCustomer({ ...newCustomer, email: e.target.value })} /></label>
            <label className="bill-check"><input type="checkbox" checked={newCustomer.whatsappOptIn} onChange={(e) => setNewCustomer({ ...newCustomer, whatsappOptIn: e.target.checked })} /> Agreed to WhatsApp messages</label>
            <button type="button" className="text-action" onClick={() => setNewCustomer(null)}>Find an existing customer instead</button></div>
        : <><input className="text-input" placeholder="Search account, name or phone" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find the customer" autoFocus />
          <ul className="bill-pick-list">{found === null ? <li className="nms-sub">Searching…</li> : found.map((c) => <li key={c.id}><button type="button" onClick={() => setCustomer(c)}><strong>{c.accountRef}</strong> · {c.name}{c.services ? <small> · {c.services} service{c.services > 1 ? "s" : ""}</small> : null}</button></li>)}
            {found && !found.length && <li className="nms-sub">No customer matches.</li>}
            <li><button type="button" className="bill-pick-add" onClick={() => setNewCustomer({ accountRef: "", name: q.trim(), phone: "", email: "", whatsappOptIn: false })}><Plus size={11} aria-hidden /> New customer</button></li></ul></>}
    </fieldset>
    <div className="bill-row">
      <label><span className="field-label">Plan</span><select className="select-input" value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>{plans.map((p) => <option key={p.id} value={p.id}>{p.name} · {speed(p.downloadKbps)} · {naira(p.priceKobo)}</option>)}</select></label>
      <label><span className="field-label">Connection</span><select className="select-input" value={form.accessType} onChange={(e) => setForm({ ...form, accessType: e.target.value as "PPPOE" | "STATIC" })}><option value="PPPOE">PPPoE (home, small business)</option><option value="STATIC">Static IP (enterprise link)</option></select></label>
      <label><span className="field-label">Router (NAS)</span><select className="select-input" value={form.nasId} onChange={(e) => setForm({ ...form, nasId: e.target.value })}><option value="">Any (PPPoE)</option>{nas.map((n) => <option key={n.id} value={n.id}>{n.name} · {n.ipAddress}</option>)}</select></label>
    </div>
    <div className="bill-row">
      {form.accessType === "PPPOE" && <label><span className="field-label">PPPoE user name</span><input className="text-input" placeholder={customer ? `${customer.accountRef.toLowerCase()} (default)` : "from the account number"} value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>}
      <label><span className="field-label">{form.accessType === "PPPOE" ? "Fixed IP (optional)" : "Customer IP address"}</span><input className="text-input" inputMode="decimal" placeholder="e.g. 100.64.10.25" value={form.staticIp} required={form.accessType === "STATIC"} onChange={(e) => setForm({ ...form, staticIp: e.target.value })} /></label>
      <label><span className="field-label">Start as</span><select className="select-input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as "PENDING" | "ACTIVE" })}><option value="ACTIVE">Active now</option><option value="PENDING">Not active yet (awaiting payment)</option></select></label>
      <label><span className="field-label">Paid until</span><input className="text-input" type="date" value={form.paidUntil} onChange={(e) => setForm({ ...form, paidUntil: e.target.value })} /></label>
    </div>
    <label className="bill-check"><input type="checkbox" checked={form.neverSuspend} onChange={(e) => setForm({ ...form, neverSuspend: e.target.checked })} /> Never suspend automatically (VIP, staff, government)</label>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="bill-row"><button type="submit" className="primary-button" disabled={busy || (!customer && !newCustomer)}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Plus size={13} aria-hidden />} Add subscriber</button></div>
  </form>;
}

function SubscriberDetail({ id, plans, nas, canOperate, canManage, onClose, onChanged, onPassword }: { id: string; plans: Plan[]; nas: Nas[]; canOperate: boolean; canManage: boolean; onClose: () => void; onChanged: () => Promise<unknown>; onPassword: (u: string, p: string) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [change, setChange] = useState<{ status?: Status; planId?: string; paidUntil?: string; reason: string } | null>(null);
  const load = useCallback(() => api<Detail>(`/api/billing/subscriptions/${id}`).then(setD).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")), [id]);
  useEffect(() => { setD(null); void load(); }, [load]);

  const patch = async (body: Record<string, unknown>, what: string) => {
    setBusy(what); setError(""); setNotice("");
    try {
      const r = await api<{ router: RouterResult[] }>(`/api/billing/subscriptions/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      setChange(null); await Promise.all([load(), onChanged()]);
      setNotice(`Saved. ${routerNotice(r.router)}`);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); } finally { setBusy(""); }
  };
  const reset = async () => {
    if (!d || !window.confirm(`Issue a new PPPoE password for ${d.customer.name}? The old one stops working at the next login.`)) return;
    setBusy("password"); setError("");
    try { const r = await api<{ password: string }>(`/api/billing/subscriptions/${id}/password`, { method: "POST" }); onPassword(d.username!, r.password); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to reset."); } finally { setBusy(""); }
  };
  const disconnect = async () => {
    setBusy("disconnect"); setError(""); setNotice("");
    try { const r = await api<{ router: RouterResult[] }>(`/api/billing/subscriptions/${id}/disconnect`, { method: "POST" }); setNotice(routerNotice(r.router)); await Promise.all([load(), onChanged()]); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to disconnect."); } finally { setBusy(""); }
  };
  if (!d) return <div className="bill-detail">{error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>}</div>;
  const live = d.status !== "TERMINATED";
  return <div className="bill-detail" aria-label={`Subscriber ${d.customer.name}`}>
    <div className="bill-form-head">
      <div><span className="eyebrow">{d.customer.accountRef} · {d.accessType === "PPPOE" ? "PPPOE" : "STATIC IP"}</span><h2>{d.customer.name} <StatusPill status={d.status} /></h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
    <dl className="bill-facts">
      <div><dt>Plan</dt><dd>{d.plan.name} · {speed(d.plan.downloadKbps)} down / {speed(d.plan.uploadKbps)} up · {naira(d.plan.priceKobo)}/month</dd></div>
      <div><dt>Login</dt><dd className="nms-mono">{d.username ?? "—"}{d.staticIp ? ` · ${d.staticIp}` : ""}</dd></div>
      <div><dt>Router</dt><dd>{d.nas ? `${d.nas.name} (${d.nas.ipAddress})` : "Any"}</dd></div>
      <div><dt>Paid until</dt><dd>{day(d.paidUntil)} · grace {d.graceDays} day{d.graceDays === 1 ? "" : "s"}{d.neverSuspend ? " · never suspended" : ""}</dd></div>
      <div><dt>Now</dt><dd>{d.online ? <span className="bill-online"><Wifi size={11} aria-hidden /> Online at {d.online.ip ?? "—"} via {d.online.nas} since {when(d.online.since)}</span> : d.accessType === "PPPOE" ? <span className="bill-offline"><WifiOff size={11} aria-hidden /> Offline</span> : "Static link (no login)"}</dd></div>
      <div><dt>Phone</dt><dd>{d.customer.phone ?? "—"}</dd></div>
      {d.ont && <div><dt>Fibre (ONT)</dt><dd>{d.ont.status === "ONLINE" ? <span className="bill-online">ONT online</span> : <span className="bill-offline">{d.ont.cause === "LOS" ? "Lost signal (fibre)" : d.ont.cause === "DYING_GASP" ? "Power off at the customer" : "ONT offline"}</span>} since {when(d.ont.since)}
        {d.ont.rxDbm !== null && <> · light <strong className={d.ont.rxDbm > -25 ? "tone-ok-ink" : d.ont.rxDbm > -27 ? "tone-warn-ink" : "tone-bad-ink"}>{d.ont.rxDbm.toFixed(1)} dBm</strong></>}
        <small className="nms-sub">{d.ont.olt}{d.ont.port ? ` · ${d.ont.port}` : ""} · ONT {d.ont.ontId}{d.ont.serial ? ` · ${d.ont.serial}` : ""}</small></dd></div>}
    </dl>
    {canOperate && live && <div className="bill-actions">
      {d.status !== "ACTIVE" && <button type="button" className="soft-button" disabled={!!busy} onClick={() => setChange({ status: "ACTIVE", reason: "" })}><CheckCircle2 size={13} aria-hidden /> Activate</button>}
      {d.status !== "SUSPENDED" && <button type="button" className="soft-button" disabled={!!busy} onClick={() => setChange({ status: "SUSPENDED", reason: "" })}><CirclePause size={13} aria-hidden /> Suspend</button>}
      <button type="button" className="soft-button" disabled={!!busy} onClick={() => setChange({ planId: d.plan.id, reason: "" })}>Change plan</button>
      <button type="button" className="soft-button" disabled={!!busy} onClick={() => setChange({ paidUntil: d.paidUntil?.slice(0, 10) ?? "", reason: "" })}>Set paid-until</button>
      {d.accessType === "PPPOE" && d.online && <button type="button" className="soft-button" disabled={!!busy} onClick={() => void disconnect()} title="Drop the session; the customer's router reconnects at once with the current settings">{busy === "disconnect" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Unplug size={13} aria-hidden />} Disconnect now</button>}
      {d.accessType === "PPPOE" && <button type="button" className="soft-button" disabled={!!busy} onClick={() => void reset()}>{busy === "password" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <KeyRound size={13} aria-hidden />} New password</button>}
      <label className="bill-check"><input type="checkbox" checked={d.neverSuspend} disabled={!!busy} onChange={(e) => void patch({ neverSuspend: e.target.checked }, "flag")} /> Never suspend</label>
      <button type="button" className="text-action danger-action" disabled={!!busy} onClick={() => setChange({ status: "TERMINATED", reason: "" })}>Terminate…</button>
    </div>}
    {change && <form className="bill-change" onSubmit={(e) => { e.preventDefault(); void patch({ ...(change.status ? { status: change.status } : {}), ...(change.planId !== undefined ? { planId: change.planId } : {}), ...(change.paidUntil !== undefined ? { paidUntil: change.paidUntil ? new Date(`${change.paidUntil}T23:59:59`).toISOString() : null } : {}), ...(change.reason.trim() ? { reason: change.reason.trim() } : {}) }, "change"); }}>
      {change.status && <strong>{change.status === "TERMINATED" ? "Terminate the service (cannot be reopened)" : `${STATUS[change.status].label}`}</strong>}
      {change.planId !== undefined && <select className="select-input" value={change.planId} onChange={(e) => setChange({ ...change, planId: e.target.value })} aria-label="New plan">{plans.map((p) => <option key={p.id} value={p.id}>{p.name} · {speed(p.downloadKbps)} · {naira(p.priceKobo)}</option>)}</select>}
      {change.paidUntil !== undefined && <input className="text-input" type="date" value={change.paidUntil} onChange={(e) => setChange({ ...change, paidUntil: e.target.value })} aria-label="Paid until" />}
      <input className="text-input" placeholder="Reason (kept in the history)" value={change.reason} maxLength={500} onChange={(e) => setChange({ ...change, reason: e.target.value })} required={change.status === "TERMINATED" || change.status === "SUSPENDED"} />
      <button type="submit" className={change.status === "TERMINATED" ? "primary-button danger" : "primary-button"} disabled={!!busy}>{busy === "change" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button>
      <button type="button" className="text-action" onClick={() => setChange(null)}>Cancel</button>
    </form>}
    {notice && <p className="bill-notice" role="status"><ShieldCheck size={12} aria-hidden /> {notice}</p>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {nas.length === 0 && d.accessType === "PPPOE" && <p className="bill-notice">No RADIUS router is registered yet: add one under RADIUS routers so this customer can log in.</p>}
    {live && <TermsPanel subscriptionId={d.id} canOperate={canOperate} canManage={canManage} />}
    <WalletPanel customerId={d.customer.id} canOperate={canOperate} canManage={canManage} onChanged={async () => { await Promise.all([load(), onChanged()]); }} />
    <div className="bill-grid">
      <section><h3>Sessions</h3>{!d.sessions.length ? <p className="nms-sub">No sessions recorded yet.</p> : <div className="table-wrap"><table className="data-table compact"><thead><tr><th>Started</th><th>Ended</th><th>IP</th><th className="num">Down</th><th className="num">Up</th></tr></thead>
        <tbody>{d.sessions.map((s, i) => <tr key={i}><td>{when(s.start)}</td><td>{s.stop ? `${when(s.stop)}${s.cause ? ` · ${s.cause}` : ""}` : <span className="bill-online">online</span>}</td><td className="nms-mono">{s.ip ?? "—"}</td><td className="num">{bytes(s.down)}</td><td className="num">{bytes(s.up)}</td></tr>)}</tbody></table></div>}</section>
      <section>{d.actions.length > 0 && <><h3>Router</h3><ul className="bill-list">{d.actions.map((a) => <li key={a.id}>{a.status === "DONE" ? <CheckCircle2 size={11} className="tone-ok-ink" aria-hidden /> : a.status === "FAILED" ? <XCircle size={11} className="tone-bad-ink" aria-hidden /> : <RefreshCw size={11} aria-hidden />} <time>{when(a.createdAt)}</time> {ACTION_TEXT[a.kind] ?? a.kind}: {a.status === "DONE" ? a.result : a.status === "FAILED" ? `gave up after ${a.attempts} tries — ${a.lastError}` : `retrying (${a.attempts} tries${a.lastError ? `; ${a.lastError}` : ""})`}</li>)}</ul></>}
        <h3>Login attempts</h3>{!d.logins.length ? <p className="nms-sub">None yet.</p> : <ul className="bill-list">{d.logins.map((l, i) => <li key={i}>{l.reply === "Access-Accept" ? <CheckCircle2 size={11} className="tone-ok-ink" aria-hidden /> : <XCircle size={11} className="tone-bad-ink" aria-hidden />} {when(l.at)} · {l.reply === "Access-Accept" ? "accepted" : "rejected"}</li>)}</ul>}
        <h3>History</h3><ul className="bill-list">{d.events.map((e) => <li key={e.id}><time>{when(e.at)}</time> {e.kind === "STATUS" ? `${e.fromStatus ? STATUS[e.fromStatus].label : "—"} → ${e.toStatus ? STATUS[e.toStatus].label : "—"}` : e.kind === "CREATED" ? `Added (${e.toStatus ? STATUS[e.toStatus].label.toLowerCase() : ""})` : e.kind === "PLAN" ? "Plan changed" : e.kind === "PAID_UNTIL" ? "Paid-until set" : e.kind === "PASSWORD_RESET" ? "New password issued" : e.kind === "ROUTER" ? "Router" : e.kind === "RENEWED" ? "Renewed" : "Edited"}{e.reason ? ` · ${e.reason}` : ""}{e.actor ? <small className="nms-sub"> by {e.actor}</small> : e.kind === "ROUTER" ? null : <small className="nms-sub"> automatically</small>}</li>)}</ul></section>
    </div>
  </div>;
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

function Plans({ plans, canManage, onChanged }: { plans: Plan[]; canManage: boolean; onChanged: () => Promise<void> }) {
  const empty = { id: "", name: "", down: "", up: "", price: "", vat: "7.5", vatInclusive: true, active: true };
  const [form, setForm] = useState<typeof empty | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const edit = (p: Plan) => setForm({ id: p.id, name: p.name, down: String(p.downloadKbps / 1000), up: String(p.uploadKbps / 1000), price: String(p.priceKobo / 100), vat: String(p.vatPercent), vatInclusive: p.vatInclusive, active: p.active });
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setBusy(true); setError("");
    const body = { name: form.name.trim(), downloadKbps: Math.round(Number(form.down) * 1000), uploadKbps: Math.round(Number(form.up) * 1000), priceKobo: Math.round(Number(form.price) * 100), vatPercent: Number(form.vat), vatInclusive: form.vatInclusive, active: form.active };
    try {
      const saved = await api<{ speedChanges?: number }>(form.id ? `/api/billing/plans/${form.id}` : "/api/billing/plans", { method: form.id ? "PATCH" : "POST", body: JSON.stringify(body) });
      setForm(null); setNotice(saved.speedChanges ? `Saved. ${saved.speedChanges} online subscriber${saved.speedChanges === 1 ? "" : "s"} get the new speed now; the rest at their next login.` : "Saved."); await onChanged();
    }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save the plan."); } finally { setBusy(false); }
  };
  return <section className="panel ops-panel">
    <div className="bill-toolbar"><p className="bill-lead">Speeds are sent to the router as the MikroTik rate limit. Price changes apply from each subscriber&apos;s next renewal.</p>
      {canManage && !form && <button type="button" className="primary-button" onClick={() => setForm(empty)}><Plus size={14} aria-hidden /> Add plan</button>}</div>
    {form && <form className="bill-form" onSubmit={(e) => void save(e)}>
      <div className="bill-row">
        <label><span className="field-label">Name</span><input className="text-input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Home 50" /></label>
        <label><span className="field-label">Download (Mb/s)</span><input className="text-input" type="number" min="0.0625" step="any" required value={form.down} onChange={(e) => setForm({ ...form, down: e.target.value })} /></label>
        <label><span className="field-label">Upload (Mb/s)</span><input className="text-input" type="number" min="0.0625" step="any" required value={form.up} onChange={(e) => setForm({ ...form, up: e.target.value })} /></label>
        <label><span className="field-label">Monthly price (₦)</span><input className="text-input" type="number" min="0" step="0.01" required value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></label>
        <label><span className="field-label">VAT %</span><input className="text-input" type="number" min="0" max="50" step="0.1" value={form.vat} onChange={(e) => setForm({ ...form, vat: e.target.value })} /></label>
      </div>
      <div className="bill-row">
        <label className="bill-check"><input type="checkbox" checked={form.vatInclusive} onChange={(e) => setForm({ ...form, vatInclusive: e.target.checked })} /> Price includes VAT</label>
        <label className="bill-check"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Offered to new subscribers</label>
        <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save plan</button>
        <button type="button" className="text-action" onClick={() => setForm(null)}>Cancel</button>
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
    </form>}
    {notice && <p className="bill-notice" role="status"><ShieldCheck size={12} aria-hidden /> {notice}</p>}
    {!plans.length ? <div className="ops-empty">No plans yet.{canManage ? " Add your first plan." : ""}</div>
      : <div className="table-wrap"><table className="data-table"><thead><tr><th>Plan</th><th>Download</th><th>Upload</th><th className="num">Monthly price</th><th>VAT</th><th className="num">Subscribers</th><th></th></tr></thead>
        <tbody>{plans.map((p) => <tr key={p.id} className={p.active ? "" : "muted"}><td><strong>{p.name}</strong>{!p.active && <small className="nms-sub"> · not offered</small>}</td><td>{speed(p.downloadKbps)}</td><td>{speed(p.uploadKbps)}</td><td className="num">{naira(p.priceKobo)}</td><td>{p.vatPercent} % {p.vatInclusive ? "included" : "added"}</td><td className="num">{p.subscribers}</td><td>{canManage && <button type="button" className="text-action" onClick={() => edit(p)}>Edit</button>}</td></tr>)}</tbody></table></div>}
  </section>;
}

// ---------------------------------------------------------------------------
// RADIUS routers
// ---------------------------------------------------------------------------

function Routers({ nas, canManage, onChanged }: { nas: Nas[]; canManage: boolean; onChanged: () => Promise<void> }) {
  const [form, setForm] = useState<{ name: string; ipAddress: string; secret: string } | null>(null);
  const [setupFor, setSetupFor] = useState<string | null>(null);
  const [shown, setShown] = useState<{ name: string; ipAddress: string; secret: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generate = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 55]).join("");
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setBusy(true); setError("");
    try { await api("/api/billing/nas", { method: "POST", body: JSON.stringify(form) }); setShown(form); setForm(null); await onChanged(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to add the router."); } finally { setBusy(false); }
  };
  const remove = async (n: Nas) => {
    if (!window.confirm(`Remove ${n.name} (${n.ipAddress}) from RADIUS? It can no longer log subscribers in.`)) return;
    try { await api(`/api/billing/nas/${n.id}`, { method: "DELETE" }); await onChanged(); } catch (err) { setError(err instanceof Error ? err.message : "Unable to remove."); }
  };
  const commands = (n: { ipAddress: string; secret?: string }) => [
    `/radius add service=ppp address=<RADIUS-server-IP> secret=${n.secret ?? "<the secret>"} src-address=${n.ipAddress} timeout=3s`,
    "/radius incoming set accept=yes port=3799",
    "/ppp aaa set use-radius=yes accounting=yes interim-update=5m",
    "# Check only (do not change on a live router: it can restart the PPPoE server and drop every session).",
    "# The authentication list must include mschap2 (the default does):",
    "/interface pppoe-server server print",
  ].join("\n");
  return <section className="panel ops-panel">
    <div className="bill-toolbar"><p className="bill-lead">Each PPPoE concentrator that asks RADIUS. FreeRADIUS reads this list when it starts: restart the <code>radius</code> service after adding a router.</p>
      {canManage && !form && <button type="button" className="primary-button" onClick={() => { setShown(null); setForm({ name: "", ipAddress: "", secret: generate() }); }}><Plus size={14} aria-hidden /> Add router</button>}</div>
    {form && <form className="bill-form" onSubmit={(e) => void save(e)}>
      <div className="bill-row">
        <label><span className="field-label">Name</span><input className="text-input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Alagbole-Core" /></label>
        <label><span className="field-label">Address it sends RADIUS from</span><input className="text-input" required inputMode="decimal" value={form.ipAddress} onChange={(e) => setForm({ ...form, ipAddress: e.target.value })} placeholder="10.0.0.1" /></label>
        <label><span className="field-label">Shared secret</span><input className="text-input nms-mono" required minLength={12} value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} /></label>
        <button type="button" className="text-action" onClick={() => setForm({ ...form, secret: generate() })}>New secret</button>
      </div>
      <div className="bill-row"><button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Router size={13} aria-hidden />} Add router</button><button type="button" className="text-action" onClick={() => setForm(null)}>Cancel</button></div>
      {error && <div className="form-error" role="alert">{error}</div>}
    </form>}
    {shown && <div className="bill-secret" role="status"><Router size={16} aria-hidden /><div>
      <strong>Set up {shown.name} — the secret is shown only now</strong>
      <p>On the MikroTik terminal (replace &lt;RADIUS-server-IP&gt; with the address of the server running RADIUS):</p>
      <pre className="bill-pre">{commands(shown)}</pre><CopyText text={commands(shown)} label="commands" />
      <small>Then restart the <code>radius</code> service so FreeRADIUS loads the new router.</small></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={() => setShown(null)}><X size={13} /></button></div>}
    {!nas.length ? <div className="ops-empty">No RADIUS routers yet.{canManage ? " Add the router your PPPoE customers connect to." : ""}</div>
      : <div className="table-wrap"><table className="data-table"><thead><tr><th>Router</th><th>Address</th><th>Secret</th><th>Disconnect port</th><th>Static-IP API</th><th></th></tr></thead>
        <tbody>{nas.map((n) => <tr key={n.id} className={setupFor === n.id ? "selected" : ""}><td><strong>{n.name}</strong></td><td className="nms-mono">{n.ipAddress}</td><td className="nms-mono">{n.secretHint}</td><td>{n.coaPort}</td>
          <td>{n.apiUrl ? <span className="bill-online"><Plug size={11} aria-hidden /> API set</span> : <span className="nms-sub">not set</span>}</td>
          <td><button type="button" className="text-action" onClick={() => setSetupFor(setupFor === n.id ? null : n.id)}>{setupFor === n.id ? "Hide setup" : "Setup"}</button>{canManage && <> · <button type="button" className="text-action danger-action" onClick={() => void remove(n)}>Remove</button></>}</td></tr>)}</tbody></table></div>}
    {setupFor && nas.find((n) => n.id === setupFor) && <RouterSetup key={setupFor} nas={nas.find((n) => n.id === setupFor)!} canManage={canManage} commands={commands} onChanged={onChanged} />}
    {error && !form && <div className="form-error" role="alert">{error}</div>}
  </section>;
}

/** Per-router setup: RADIUS and disconnect, the walled garden, and the static-IP API login. */
function RouterSetup({ nas: n, canManage, commands, onChanged }: { nas: Nas; canManage: boolean; commands: (n: { ipAddress: string; secret?: string }) => string; onChanged: () => Promise<void> }) {
  const [pausedPath, setPausedPath] = useState<string | null>(null);
  const [form, setForm] = useState({ apiUrl: n.apiUrl ?? `https://${n.ipAddress}`, apiUser: n.apiUser ?? "fiberops", apiPassword: "", apiInsecureTls: n.apiUrl ? n.apiInsecureTls : true });
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { void api<{ pausedPath: string }>("/api/billing/setup").then((s) => setPausedPath(s.pausedPath)).catch(() => {}); }, []);
  const host = typeof window === "undefined" ? "<app-host>" : window.location.host;
  const origin = typeof window === "undefined" ? "https://<app-host>" : window.location.origin;
  const garden = [
    `# Walled garden for suspended subscribers (docs/p9-billing.md §3). Their session IP is put in fo-suspended by RADIUS.`,
    `/ip firewall address-list add list=fo-portal address=${host.replace(/:\d+$/, "")} comment="FiberOps portal"`,
    `/ip firewall filter add chain=forward src-address-list=fo-suspended protocol=udp dst-port=53 action=accept place-before=0 comment="fo: DNS for suspended"`,
    `/ip firewall filter add chain=forward src-address-list=fo-suspended dst-address-list=fo-portal action=accept place-before=1 comment="fo: portal for suspended"`,
    `/ip firewall filter add chain=forward src-address-list=fo-suspended action=drop place-before=2 comment="fo: block suspended"`,
    `/ip proxy set enabled=yes port=8099`,
    `/ip proxy access add dst-host=${host.replace(/:\d+$/, "")} action=allow comment="fo: portal"`,
    `/ip proxy access add action=redirect action-data=${origin}${pausedPath ?? "/paused/<organization>"} comment="fo: show the paused page"`,
    `/ip firewall nat add chain=dstnat src-address-list=fo-suspended protocol=tcp dst-port=80 action=redirect to-ports=8099 place-before=0 comment="fo: web to the paused page"`,
    `/ip firewall filter add chain=input protocol=tcp dst-port=8099 src-address-list=!fo-suspended action=drop place-before=0 comment="fo: proxy only for suspended"`,
  ].join("\n");
  const apiSetup = [
    `/user group add name=fiberops-api policy=read,write,api,rest-api`,
    `/user add name=${form.apiUser || "fiberops"} group=fiberops-api password=<strong password> address=<app server IP>`,
    `/ip service set www-ssl disabled=no address=<app server IP>   # needs a certificate on the router`,
  ].join("\n");
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy("save"); setMessage(null);
    try { await api(`/api/billing/nas/${n.id}`, { method: "PATCH", body: JSON.stringify({ apiUrl: form.apiUrl.trim() || null, apiUser: form.apiUser.trim() || null, apiInsecureTls: form.apiInsecureTls, ...(form.apiPassword ? { apiPassword: form.apiPassword } : {}) }) }); setForm({ ...form, apiPassword: "" }); setMessage({ ok: true, text: "Saved." }); await onChanged(); }
    catch (err) { setMessage({ ok: false, text: err instanceof Error ? err.message : "Unable to save." }); } finally { setBusy(""); }
  };
  const test = async () => {
    setBusy("test"); setMessage(null);
    try { const r = await api<{ name: string; version: string }>(`/api/billing/nas/${n.id}/test`, { method: "POST" }); setMessage({ ok: true, text: `Connected: ${r.name}, RouterOS ${r.version}.` }); }
    catch (err) { setMessage({ ok: false, text: err instanceof Error ? err.message : "Unable to connect." }); } finally { setBusy(""); }
  };
  return <div className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">SETUP · {n.ipAddress}</span><h2>{n.name}</h2></div></div>
    <section><h3>1. RADIUS and instant disconnect</h3><pre className="bill-pre">{commands(n)}</pre><CopyText text={commands(n)} label="RADIUS commands" />
      <p className="bill-lead">The app sends disconnects and speed changes to UDP {n.coaPort} on {n.ipAddress}: allow it from the app server in the router&apos;s firewall.</p></section>
    <section><h3>2. Walled garden for suspended customers</h3>
      <p className="bill-lead">Suspended subscribers can reach only DNS and this app; web pages show the &ldquo;service paused&rdquo; page (<a href={pausedPath ?? "#"} target="_blank" rel="noreferrer">preview</a>). Rules go to the top of the lists: check them against your existing firewall first. HTTPS sites cannot be redirected, so those just fail to load.</p>
      <pre className="bill-pre">{garden}</pre><CopyText text={garden} label="walled garden script" /></section>
    <section><h3>3. Static-IP links (RouterOS REST API)</h3>
      <p className="bill-lead">Only needed for enterprise links without PPPoE: their address is added to <code>fo-suspended</code> while suspended. RouterOS v7.</p>
      <pre className="bill-pre">{apiSetup}</pre>
      {canManage && <form className="bill-row" onSubmit={(e) => void save(e)}>
        <label><span className="field-label">API address</span><input className="text-input" value={form.apiUrl} onChange={(e) => setForm({ ...form, apiUrl: e.target.value })} placeholder="https://10.0.0.1" /></label>
        <label><span className="field-label">API user</span><input className="text-input" value={form.apiUser} onChange={(e) => setForm({ ...form, apiUser: e.target.value })} /></label>
        <label><span className="field-label">API password</span><input className="text-input" type="password" autoComplete="new-password" value={form.apiPassword} onChange={(e) => setForm({ ...form, apiPassword: e.target.value })} placeholder={n.hasApiPassword ? "saved — type to replace" : ""} /></label>
        <label className="bill-check"><input type="checkbox" checked={form.apiInsecureTls} onChange={(e) => setForm({ ...form, apiInsecureTls: e.target.checked })} /> Accept the router&apos;s own certificate</label>
        <button type="submit" className="soft-button" disabled={!!busy}>{busy === "save" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button>
        <button type="button" className="soft-button" disabled={!!busy || !n.apiUrl} onClick={() => void test()}>{busy === "test" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Plug size={13} aria-hidden />} Test</button>
      </form>}
      {message && <p className={message.ok ? "bill-notice" : "form-error"} role="status">{message.text}</p>}</section>
  </div>;
}

type Terms = { termMonths: number; discount: { percent: number; until: string | null; reason: string | null }; options: Array<{ months: number; amountKobo: number; fullKobo: number; termDiscount: number; current: boolean }> };

/** How often the service is paid (1, 3, 12 months) and a personal discount (T9). */
function TermsPanel({ subscriptionId, canOperate, canManage }: { subscriptionId: string; canOperate: boolean; canManage: boolean }) {
  const [t, setT] = useState<Terms | null>(null);
  const [disc, setDisc] = useState<{ percent: string; until: string; reason: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => { const r = await fetch(`/api/billing/subscriptions/${subscriptionId}/terms`, { credentials: "include" }); if (r.ok) setT(await r.json()); }, [subscriptionId]);
  useEffect(() => { void load(); }, [load]);
  const post = async (body: Record<string, unknown>, done: string) => {
    setMsg(null);
    const r = await fetch(`/api/billing/subscriptions/${subscriptionId}/terms`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg({ ok: false, text: (d as { error?: string }).error ?? "Unable to save." }); return; }
    setMsg({ ok: true, text: done }); setDisc(null); await load();
  };
  if (!t) return null;
  return <section className="bill-terms">
    <span className="field-label">Billing term (from the next renewal)</span>
    <div className="bill-row">{t.options.map((o) => <button key={o.months} type="button" className={`nms-chip ${o.current ? "active" : ""}`} disabled={!canOperate || o.current} onClick={() => void post({ action: "term", termMonths: o.months }, `Pays every ${o.months} month${o.months === 1 ? "" : "s"} from the next renewal.`)}>
      {o.months === 1 ? "Monthly" : `${o.months} months`} · {naira(o.amountKobo)}{o.termDiscount ? ` (−${o.termDiscount} %)` : ""}</button>)}</div>
    <p className="nms-sub">Discount: {t.discount.percent ? `${t.discount.percent} %${t.discount.until ? ` until ${t.discount.until.slice(0, 10)}` : ""} · ${t.discount.reason ?? ""}` : "none"}
      {canManage && !disc && <> · <button type="button" className="text-action" onClick={() => setDisc({ percent: String(t.discount.percent || ""), until: t.discount.until?.slice(0, 10) ?? "", reason: t.discount.reason ?? "" })}>{t.discount.percent ? "Change" : "Give a discount"}</button></>}</p>
    {disc && <form className="bill-change" onSubmit={(e) => { e.preventDefault(); void post({ action: "discount", percent: Number(disc.percent) || 0, until: disc.until || null, reason: disc.reason || null }, Number(disc.percent) ? "Discount saved; it applies from the next renewal." : "Discount removed."); }}>
      <input className="text-input" type="number" min={0} max={100} step={0.5} placeholder="% (0 removes it)" value={disc.percent} onChange={(e) => setDisc({ ...disc, percent: e.target.value })} aria-label="Discount percent" />
      <input className="text-input" type="date" value={disc.until} onChange={(e) => setDisc({ ...disc, until: e.target.value })} aria-label="Until (optional)" />
      <input className="text-input" placeholder="Why (kept in the history)" maxLength={200} value={disc.reason} onChange={(e) => setDisc({ ...disc, reason: e.target.value })} />
      <button type="submit" className="primary-button">Save</button><button type="button" className="text-action" onClick={() => setDisc(null)}>Cancel</button>
    </form>}
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
  </section>;
}
