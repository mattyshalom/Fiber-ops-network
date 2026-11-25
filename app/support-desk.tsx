"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Headset, LoaderCircle, RefreshCw, Search, Wifi, WifiOff } from "lucide-react";
import { MoneyRights, naira, WalletPanel } from "@/app/billing-cycle";
import { TicketDetail } from "@/app/billing-support";

/**
 * Support desk (docs/p11-modules.md §8): the queue on the left, one customer on one screen on the
 * right — connection check, services and who is online, ONT, wallet, tickets, open incidents.
 */

type Row = { id: string; subject: string; status: string; updatedAt: string; awaitingUs: boolean; customer: { id: string; accountRef: string; name: string; phone: string | null } };
type Found = { id: string; accountRef: string; name: string; phone: string | null; status: string; services: number };
type View = {
  customer: { id: string; accountRef: string; name: string; phone: string | null; email: string | null; address: string | null; status: string; telegram: boolean };
  services: Array<{ id: string; username: string | null; status: string; paidUntil: string | null; plan: string; online: { since: string | null; ip: string | null } | null }>;
  check: { state: string; tone: "ok" | "warn" | "bad"; title: string; advice: string[]; since: string | null; lightDbm: number | null };
  balanceKobo: number;
  ont: { olt: string; ontId: number; serial: string | null; status: string; since: string; rxDbm: number | null } | null;
  tickets: Array<{ id: string; subject: string; status: string; updatedAt: string; awaitingUs: boolean }>;
  incidents: Array<{ id: string; title: string; status: string; severity: string; currentTeam: string; createdAt: string }>;
  modules: { monitoring: boolean; incidents: boolean };
};

const STATUS: Record<string, string> = { OPEN: "Open", IN_PROGRESS: "In progress", WAITING_CUSTOMER: "Waiting for customer", RESOLVED: "Resolved", CLOSED: "Closed" };
const human = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replaceAll("_", " ");
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
async function api<T>(path: string): Promise<T> {
  const r = await fetch(path, { credentials: "include", cache: "no-store" });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export function SupportDesk({ canOperate, canManage, canPay, canFinance }: { canOperate: boolean; canManage: boolean; canPay: boolean; canFinance: boolean }) {
  const [queue, setQueue] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [ticketId, setTicketId] = useState<string | null>(null);

  const loadQueue = useCallback(() => api<{ tickets: Row[] }>("/api/billing/tickets?status=open")
    .then((d) => setQueue([...d.tickets].sort((a, b) => Number(b.awaitingUs) - Number(a.awaitingUs) || b.updatedAt.localeCompare(a.updatedAt))))
    .catch(() => setQueue([])), []);
  useEffect(() => { void loadQueue(); const t = setInterval(() => { if (document.visibilityState === "visible") void loadQueue(); }, 30_000); return () => clearInterval(t); }, [loadQueue]);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setFound(null); return; }
    const t = setTimeout(() => { void api<Found[]>(`/api/billing/customers?q=${encodeURIComponent(term)}`).then(setFound).catch(() => setFound([])); }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const open = (id: string, ticket: string | null = null) => { setCustomerId(id); setTicketId(ticket); };
  const waiting = queue?.filter((t) => t.awaitingUs).length ?? 0;
  return <MoneyRights.Provider value={{ pay: canPay, finance: canFinance }}><div className="desk">
    <aside className="desk-side">
      <div className="workspace-title"><span className="eyebrow">SUPPORT DESK</span><h1>Customers</h1></div>
      <label className="desk-search"><Search size={14} aria-hidden /><input className="text-input" placeholder="Name, account, phone or PPPoE user" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a customer" autoFocus /></label>
      {found && <ul className="desk-list" aria-label="Search results">
        {!found.length ? <li className="desk-empty">No customer matches.</li> : found.map((c) => <li key={c.id}><button type="button" className={customerId === c.id ? "active" : ""} onClick={() => open(c.id)}>
          <strong>{c.name}</strong><small>{c.accountRef}{c.phone ? ` · ${c.phone}` : ""} · {c.services} service{c.services === 1 ? "" : "s"}</small></button></li>)}
      </ul>}
      <h2 className="desk-h">Open requests {waiting > 0 && <span className="bill-status tone-warn">{waiting} need a reply</span>}</h2>
      {!queue ? <p className="desk-empty"><LoaderCircle size={13} className="spin" /> Loading…</p> : !queue.length ? <p className="desk-empty">No open requests.</p>
        : <ul className="desk-list">{queue.map((t) => <li key={t.id}><button type="button" className={ticketId === t.id ? "active" : ""} onClick={() => open(t.customer.id, t.id)}>
          <strong>{t.customer.name} · #{t.id}</strong><small>{t.subject}</small>
          <small>{t.awaitingUs ? <span className="tone-warn-ink">Needs reply</span> : STATUS[t.status] ?? t.status} · {when(t.updatedAt)}</small></button></li>)}</ul>}
    </aside>
    <main className="desk-main">
      {!customerId ? <div className="desk-placeholder"><Headset size={28} aria-hidden /><p>Find a customer, or pick a request from the queue.</p></div>
        : <CustomerView key={customerId} id={customerId} ticketId={ticketId} onTicket={setTicketId} canOperate={canOperate} canManage={canManage} onChanged={loadQueue} />}
    </main>
  </div></MoneyRights.Provider>;
}

function CustomerView({ id, ticketId, onTicket, canOperate, canManage, onChanged }: { id: string; ticketId: string | null; onTicket: (id: string | null) => void; canOperate: boolean; canManage: boolean; onChanged: () => Promise<unknown> }) {
  const [v, setV] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try { setV(await api<View>(`/api/billing/desk/customers/${id}`)); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); } finally { setLoading(false); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  if (!v) return error ? <div className="form-error">{error}</div> : <p className="desk-empty"><LoaderCircle size={14} className="spin" /> Loading…</p>;
  const c = v.customer;
  return <div className="desk-view">
    <header className="desk-head">
      <div><span className="eyebrow">{c.accountRef}{c.status !== "ACTIVE" ? ` · ${human(c.status)}` : ""}</span><h2>{c.name}</h2>
        <p>{[c.phone, c.email, c.address].filter(Boolean).join(" · ") || "No contact details"}{c.telegram ? " · Telegram connected" : ""}</p></div>
      <button type="button" className="soft-button" onClick={() => void load()} disabled={loading}><RefreshCw size={13} className={loading ? "spin" : ""} aria-hidden /> Check again</button>
    </header>
    <section className={`desk-check tone-${v.check.tone}`} aria-label="Connection check">
      {v.check.tone === "ok" ? <CheckCircle2 size={18} aria-hidden /> : <AlertTriangle size={18} aria-hidden />}
      <div><strong>{v.check.title}</strong>{v.check.since && <small> · since {when(v.check.since)}</small>}
        <ul>{v.check.advice.map((a) => <li key={a}>{a}</li>)}</ul>
        <small className="desk-note">This is what the customer sees on their page and with &quot;status&quot; on Telegram.</small></div>
    </section>
    <div className="desk-grid">
      <section className="desk-card" aria-label="Services">
        <h3>Services</h3>
        {!v.services.length ? <p className="desk-empty">No internet service yet.</p> : <ul>{v.services.map((s) => <li key={s.id}>
          {s.online ? <Wifi size={14} className="tone-ok-ink" aria-label="Online" /> : <WifiOff size={14} className="tone-bad-ink" aria-label="Offline" />}
          <div><strong>{s.plan} · {human(s.status)}</strong><small>{s.username ?? "no PPPoE user"}{s.paidUntil ? ` · paid until ${new Date(s.paidUntil).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : ""}{s.online ? ` · online since ${s.online.since ? when(s.online.since) : "?"}${s.online.ip ? ` (${s.online.ip})` : ""}` : " · offline"}</small></div>
        </li>)}</ul>}
        {v.modules.monitoring && <><h3>Fibre box (ONT)</h3>{!v.ont ? <p className="desk-empty">No ONT matched to this customer.</p>
          : <p className="desk-line"><strong className={v.ont.status === "ONLINE" ? "tone-ok-ink" : "tone-bad-ink"}>{human(v.ont.status)}</strong> since {when(v.ont.since)} · {v.ont.olt} ONT {v.ont.ontId}{v.ont.serial ? ` (${v.ont.serial})` : ""}{v.ont.rxDbm !== null ? ` · light ${v.ont.rxDbm.toFixed(1)} dBm` : ""}</p>}</>}
        {v.modules.incidents && v.incidents.length > 0 && <><h3>Open incidents</h3><ul>{v.incidents.map((i) => <li key={i.id}><AlertTriangle size={14} className="tone-warn-ink" aria-hidden /><div><strong>{i.title}</strong><small>{human(i.severity)} · {human(i.status)} · with {human(i.currentTeam)} · {when(i.createdAt)}</small></div></li>)}</ul></>}
      </section>
      <section className="desk-card" aria-label="Wallet">
        <h3>Wallet · {naira(v.balanceKobo)}</h3>
        <WalletPanel customerId={c.id} canOperate={canOperate} canManage={canManage} onChanged={load} />
      </section>
    </div>
    <section className="desk-card" aria-label="Requests">
      <h3>Requests from this customer</h3>
      {!v.tickets.length ? <p className="desk-empty">No requests yet. Customers open them from their page (Support tab).</p>
        : <ul>{v.tickets.map((t) => <li key={t.id}><div><button type="button" className="text-action" onClick={() => onTicket(ticketId === t.id ? null : t.id)}>#{t.id} · {t.subject}</button>
          <small>{t.awaitingUs ? <span className="tone-warn-ink">Needs reply</span> : STATUS[t.status] ?? t.status} · {when(t.updatedAt)}</small></div></li>)}</ul>}
      {ticketId && <TicketDetail key={ticketId} id={ticketId} canReply={canOperate} onClose={() => onTicket(null)} onChanged={async () => { await Promise.all([load(), onChanged()]); }} />}
    </section>
  </div>;
}
