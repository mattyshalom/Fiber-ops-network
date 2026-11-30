"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { LoaderCircle, MessageSquareReply, X } from "lucide-react";

/** Staff support queue (docs/p9-billing.md §18): customers' requests from their page. */

type Row = { id: string; category: string; subject: string; status: string; createdAt: string; updatedAt: string; awaitingUs: boolean; customer: { id: string; accountRef: string; name: string; phone: string | null }; assignedTo: { displayName: string } | null };
type Detail = { id: string; category: string; subject: string; status: string; createdAt: string; assignedTo: { displayName: string } | null; meta: { phone?: string; address?: string; preferredDate?: string } | null; appliedAt: string | null;
  customer: { id: string; accountRef: string; name: string; phone: string | null; email: string | null; subscriptions: Array<{ id: string; username: string | null; status: string; paidUntil: string | null; plan: { name: string } }> };
  messages: Array<{ id: string; author: string; body: string; createdAt: string; staff: { displayName: string } | null }> };
const CATEGORY: Record<string, string> = { CONNECTION: "No internet / drops", SLOW: "Slow speed", BILLING: "Billing", PASSWORD: "Password change", PLAN: "Plan change", PHONE_CHANGE: "Phone number change", RELOCATION: "Relocation", OTHER: "Other" };
const STATUS: Record<string, string> = { OPEN: "Open", IN_PROGRESS: "In progress", WAITING_CUSTOMER: "Waiting for customer", RESOLVED: "Resolved", CLOSED: "Closed" };
const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export function SupportQueue({ canReply }: { canReply: boolean }) {
  const [filter, setFilter] = useState<"open" | "closed" | "all">("open");
  const [data, setData] = useState<{ tickets: Row[]; counts: Record<string, number> } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const load = useCallback(() => api<{ tickets: Row[]; counts: Record<string, number> }>(`/api/billing/tickets?status=${filter}`).then(setData).catch(() => {}), [filter]);
  useEffect(() => { void load(); const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000); return () => clearInterval(t); }, [load]);
  const waiting = data?.tickets.filter((t) => t.awaitingUs).length ?? 0;
  return <section className="panel ops-panel">
    <div className="bill-toolbar">
      <div className="bill-tabs">{(["open", "closed", "all"] as const).map((f) => <button key={f} type="button" className={`nms-chip ${filter === f ? "active" : ""}`} onClick={() => setFilter(f)}>{f === "open" ? `Open (${(data?.counts.OPEN ?? 0) + (data?.counts.IN_PROGRESS ?? 0) + (data?.counts.WAITING_CUSTOMER ?? 0)})` : f === "closed" ? "Resolved & closed" : "All"}</button>)}</div>
      {waiting > 0 && <span className="bill-status tone-warn">{waiting} waiting for us</span>}
    </div>
    {!data ? <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>
      : !data.tickets.length ? <div className="ops-empty">No requests here. Customers open them from their page (Support tab).</div>
      : <div className="table-wrap"><table className="data-table bill-table"><thead><tr><th>#</th><th>Customer</th><th>Request</th><th>Status</th><th>Assigned</th><th>Updated</th></tr></thead>
        <tbody>{data.tickets.map((t) => <tr key={t.id} className={openId === t.id ? "selected" : ""} onClick={() => setOpenId(openId === t.id ? null : t.id)}>
          <td>#{t.id}</td><td><strong>{t.customer.name}</strong><small className="nms-sub">{t.customer.accountRef}{t.customer.phone ? ` · ${t.customer.phone}` : ""}</small></td>
          <td>{t.subject}<small className="nms-sub">{CATEGORY[t.category] ?? t.category}</small></td>
          <td><span className={`bill-status tone-${t.awaitingUs ? "warn" : t.status === "RESOLVED" || t.status === "CLOSED" ? "ok" : "none"}`}>{t.awaitingUs ? "Needs reply" : STATUS[t.status] ?? t.status}</span></td>
          <td>{t.assignedTo?.displayName ?? "—"}</td><td>{when(t.updatedAt)}</td></tr>)}</tbody></table></div>}
    {openId && <TicketDetail key={openId} id={openId} canReply={canReply} onClose={() => setOpenId(null)} onChanged={load} />}
  </section>;
}

export function TicketDetail({ id, canReply, onClose, onChanged }: { id: string; canReply: boolean; onClose: () => void; onChanged: () => Promise<unknown> }) {
  const [d, setD] = useState<Detail | null>(null);
  const [body, setBody] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => api<Detail>(`/api/billing/tickets/${id}`).then(setD).catch((e) => setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to load." })), [id]);
  useEffect(() => { void load(); }, [load]);
  const send = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      const r = await api<{ status: string; told: string[] }>(`/api/billing/tickets/${id}`, { method: "POST", body: JSON.stringify({ ...(body.trim() ? { body: body.trim() } : {}), ...(status ? { status } : {}) }) });
      setBody(""); setStatus(""); setMsg({ ok: true, text: `Saved (${STATUS[r.status] ?? r.status}). ${r.told.length ? `Customer told by ${r.told.join(" and ")}.` : "The customer sees it on their page (no WhatsApp/e-mail available)."}` });
      await Promise.all([load(), onChanged()]);
    } catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to send." }); } finally { setBusy(false); }
  };
  const applyPhone = async () => {
    if (!window.confirm(`Change ${d!.customer.accountRef}'s phone to ${d!.meta?.phone}? Sign-in codes go to the new number from now on. Confirm it is the customer first (e.g. call the old number).`)) return;
    setBusy(true); setMsg(null);
    try { await api(`/api/billing/tickets/${id}/apply`, { method: "POST" }); setMsg({ ok: true, text: "Phone changed; the customer was told on their page." }); await Promise.all([load(), onChanged()]); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to apply." }); } finally { setBusy(false); }
  };
  const preview = async () => { try { const r = await api<{ url: string }>(`/api/billing/customers/${d!.customer.id}/preview`, { method: "POST" }); window.open(r.url, "_blank", "noopener"); } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to open." }); } };
  if (!d) return <div className="bill-detail">{msg ? <div className="form-error">{msg.text}</div> : <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>}</div>;
  return <div className="bill-detail">
    <div className="bill-form-head"><div><span className="eyebrow">#{d.id} · {CATEGORY[d.category] ?? d.category} · {STATUS[d.status] ?? d.status}</span><h2>{d.subject}</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <p className="bill-contact">{d.customer.name} · {d.customer.accountRef} · {d.customer.phone ?? "no phone"} · {d.customer.email ?? "no e-mail"} · {d.customer.subscriptions.map((s) => `${s.plan.name}${s.username ? ` (${s.username})` : ""} ${s.status.toLowerCase()}`).join(", ") || "no service"} · <button type="button" className="text-action" onClick={() => void preview()}>View as customer</button></p>
    {d.category === "PHONE_CHANGE" && d.meta?.phone && <div className="bill-notice" role="note">New phone asked for: <strong>{d.meta.phone}</strong> (now {d.customer.phone ?? "none"}).{" "}
      {d.appliedAt ? `Applied ${when(d.appliedAt)}.` : canReply ? <button type="button" className="soft-button" disabled={busy} onClick={() => void applyPhone()}>Check it is really them, then apply</button> : null}</div>}
    {d.category === "RELOCATION" && d.meta?.address && <div className="bill-notice" role="note">Move to: <strong>{d.meta.address}</strong>{d.meta.preferredDate ? ` · preferred date ${d.meta.preferredDate}` : ""}. Plan the survey and the move; charge relocation work from the wallet (Charge…) if it applies.</div>}
    <ol className="bill-thread">{d.messages.map((m) => <li key={m.id} className={m.author === "CUSTOMER" ? "customer" : "staff"}><small className="nms-sub">{m.author === "CUSTOMER" ? d.customer.name : m.staff?.displayName ?? "Staff"} · {when(m.createdAt)}</small><p>{m.body}</p></li>)}</ol>
    {canReply && d.status !== "CLOSED" && <form className="bill-wa" onSubmit={(e) => void send(e)}>
      <textarea className="text-input" rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply to the customer (they are told by WhatsApp or e-mail)" maxLength={4000} />
      <div className="bill-row">
        <label><span className="field-label">Status</span><select className="select-input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{body.trim() ? "Waiting for customer (default after a reply)" : "Unchanged"}</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <button type="submit" className="primary-button" disabled={busy || (!body.trim() && !status)}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : <MessageSquareReply size={13} aria-hidden />} {body.trim() ? "Send reply" : "Update status"}</button>
      </div>
    </form>}
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
  </div>;
}
