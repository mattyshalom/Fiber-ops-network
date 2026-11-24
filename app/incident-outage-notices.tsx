"use client";

import { useCallback, useEffect, useState } from "react";
import { BellOff, BellRing, LoaderCircle, Send } from "lucide-react";

/**
 * On an incident: what the affected customers were told automatically (outage
 * and fixed), with "Notify now" and "Turn off for this incident" for Customer
 * Support and administrators (docs/p9-billing.md §21).
 */

type Notice = { id: string; kind: "OUTAGE" | "RESTORED"; status: "PENDING" | "SENT" | "NOT_SENT"; channel: string | null; detail: string | null; createdAt: string; sentAt: string | null; manual: boolean; customer: { id: string; accountRef: string; name: string } };
type View = { available: boolean; canAct?: boolean; off?: boolean; automatic?: boolean; delayMinutes?: number; open?: boolean; notices?: Notice[] };

const STATUS: Record<Notice["status"], string> = { PENDING: "Waiting to send", SENT: "Sent", NOT_SENT: "Not sent" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

export function IncidentOutageNotices({ incidentId, customerCount, refreshKey }: { incidentId: string; customerCount: number; refreshKey?: unknown }) {
  const [v, setV] = useState<View | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const r = await fetch(`/api/incidents/${incidentId}/notices`, { credentials: "include" });
    setV(r.ok ? await r.json() as View : { available: false });
  }, [incidentId]);
  useEffect(() => { setV(null); setError(""); void load().catch(() => setV({ available: false })); }, [load, refreshKey]);
  // While something is waiting to go out, look again shortly.
  const waiting = v?.notices?.some((n) => n.status === "PENDING");
  useEffect(() => { if (!waiting) return; const t = setTimeout(() => void load(), 5000); return () => clearTimeout(t); }, [waiting, load, v]);
  if (!v?.available) return null;

  const act = async (action: "notify" | "off" | "on") => {
    setBusy(action); setError("");
    try {
      const r = await fetch(`/api/incidents/${incidentId}/notices`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
      setV(d as View);
    } catch (e) { setError(e instanceof Error ? e.message : "Request failed."); } finally { setBusy(""); }
  };

  const notices = v.notices ?? [];
  const outage = notices.filter((n) => n.kind === "OUTAGE");
  const restored = notices.filter((n) => n.kind === "RESTORED");
  const count = (list: Notice[], status: Notice["status"]) => list.filter((n) => n.status === status).length;
  const byChannel = (list: Notice[]) => {
    const wa = list.filter((n) => n.status === "SENT" && n.channel === "WHATSAPP").length;
    const em = list.filter((n) => n.status === "SENT" && n.channel === "EMAIL").length;
    return [wa ? `${wa} by WhatsApp` : null, em ? `${em} by e-mail` : null].filter(Boolean).join(", ");
  };
  const summary = v.off ? "Turned off for this incident: affected customers are not messaged."
    : !outage.length ? (v.automatic && v.open ? `Affected customers will be told automatically if this is still open ${v.delayMinutes} minutes after it was opened.` : v.open ? "Affected customers have not been told. Automatic notices do not apply to this incident." : "No outage notices were sent for this incident.")
      : `Outage notice: ${count(outage, "SENT")} told${byChannel(outage) ? ` (${byChannel(outage)})` : ""}${count(outage, "PENDING") ? `, ${count(outage, "PENDING")} waiting` : ""}${count(outage, "NOT_SENT") ? `, ${count(outage, "NOT_SENT")} not reachable` : ""}.${restored.length ? ` Fixed notice: ${count(restored, "SENT")} told${count(restored, "NOT_SENT") ? `, ${count(restored, "NOT_SENT")} not reachable` : ""}.` : ""}`;

  return <div className="incident-communication-timeline incident-outage-notices">
    <div className="incident-communication-heading"><strong>{v.off ? <BellOff size={13} aria-hidden /> : <BellRing size={13} aria-hidden />} Outage messages to customers</strong><span>{summary}</span></div>
    {v.canAct && <div className="incident-outage-actions">
      {v.open && !v.off && <button type="button" className="soft-button" disabled={!!busy || !customerCount || outage.length >= customerCount} onClick={() => void act("notify")}>
        {busy === "notify" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Send size={13} aria-hidden />} {outage.length ? "Notify customers added since" : `Notify ${customerCount} customer${customerCount === 1 ? "" : "s"} now`}</button>}
      <button type="button" className="text-action" disabled={!!busy} onClick={() => void act(v.off ? "on" : "off")}>{v.off ? "Turn on for this incident" : "Turn off for this incident"}</button>
    </div>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {notices.length > 0 && <ol>{notices.map((n) => <li key={n.id}>
      <div className="incident-communication-meta"><strong>{n.customer.accountRef} · {n.customer.name}</strong><span>{n.kind === "OUTAGE" ? "Outage" : "Fixed"} · {STATUS[n.status]}{n.channel ? ` · ${n.channel === "WHATSAPP" ? "WhatsApp" : "E-mail"}` : ""}</span></div>
      <small>{n.manual ? "Sent by staff" : "Automatic"} · {when(n.sentAt ?? n.createdAt)}</small>
      {n.detail && n.status !== "SENT" && <p>{n.detail}</p>}
    </li>)}</ol>}
  </div>;
}
