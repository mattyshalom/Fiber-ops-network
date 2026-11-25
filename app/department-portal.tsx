"use client";

import { incidentRef } from "@/lib/incident-ref";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, HandHelping, LoaderCircle, RefreshCw } from "lucide-react";

type PortalItem = {
  id: string;
  title: string;
  status: string;
  severity: string;
  currentTeam: string;
  teamLabel: string;
  version: number;
  createdAt: string;
  confirmationRound: number;
  customerCount: number;
  mine: boolean;
  claimable: boolean;
  asset: { code: string; name: string } | null;
  device: { name: string } | null;
  region: { name: string } | null;
  servingPop: { code: string } | null;
  assignedTo: { displayName: string } | null;
  sla: { overdue: boolean; remainingMinutes: number } | null;
};
type PortalData = { departmentLabel: string; canClaim: boolean; items: PortalItem[] };

function humanize(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function slaLabel(sla: PortalItem["sla"]) {
  if (!sla) return null;
  const minutes = Math.abs(Math.round(sla.remainingMinutes));
  const text = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
  return sla.overdue ? `Overdue ${text}` : `${text} left`;
}

export function DepartmentPortalWorkspace({ onOpenIncident }: { onOpenIncident: (incidentId: string) => void }) {
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/portal/work");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Unable to load the department portal.");
    setData(body);
  }, []);

  useEffect(() => {
    let active = true;
    load().catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load the department portal.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [load]);

  async function refresh() {
    setLoading(true);
    setError("");
    try { await load(); } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to load the department portal."); }
    setLoading(false);
  }

  async function claim(item: PortalItem) {
    setBusyId(item.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/incidents/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "CLAIM", version: item.version }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Unable to pick up this ticket.");
      setNotice(`You picked up ${incidentRef(item)} · ${item.title}.`);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to pick up this ticket.");
      await load().catch(() => undefined);
    } finally {
      setBusyId("");
    }
  }

  const mine = data?.items.filter((item) => item.mine) ?? [];
  const queue = data?.items.filter((item) => !item.mine) ?? [];

  return <div className="portal-page">
    <div className="section-heading">
      <div><span className="eyebrow">DEPARTMENT PORTAL</span><h1>{data?.departmentLabel ?? "Department"} work</h1><p>Pick up tickets assigned to your department, act on them, and forward them until the ticket is closed.</p></div>
      <button type="button" className="soft-button" onClick={refresh} disabled={loading}><RefreshCw size={14} /> Refresh</button>
    </div>
    {error && <div className="error-banner incident-report-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {notice && <div className="incident-notice" role="status">{notice}</div>}
    {loading && !data ? <div className="panel incident-report-loading"><LoaderCircle size={17} className="spin" /> Loading department work…</div> : data && <>
      <PortalSection title="My work" hint="Tickets you have picked up or that were assigned to you." items={mine} canClaim={data.canClaim} busyId={busyId} onClaim={claim} onOpen={onOpenIncident} empty="You have no tickets in progress." />
      <PortalSection title={data.canClaim ? "Waiting for pick-up" : "Department queue"} hint={data.canClaim ? "Unclaimed tickets, or tickets held by a colleague that have not been started." : "Active tickets across every department."} items={queue} canClaim={data.canClaim} busyId={busyId} onClaim={claim} onOpen={onOpenIncident} empty="Nothing is waiting for your department." />
    </>}
  </div>;
}

function PortalSection({ title, hint, items, canClaim, busyId, onClaim, onOpen, empty }: {
  title: string;
  hint: string;
  items: PortalItem[];
  canClaim: boolean;
  busyId: string;
  onClaim: (item: PortalItem) => void;
  onOpen: (incidentId: string) => void;
  empty: string;
}) {
  return <section className="panel portal-section">
    <div className="portal-section-heading"><strong>{title} · {items.length}</strong><span>{hint}</span></div>
    {items.length ? <ul className="portal-list">{items.map((item) => <li className="portal-item" key={item.id}>
      <div className="portal-item-main">
        <strong>{incidentRef(item)} · {item.title}</strong>
        <span>{[item.region?.name, item.servingPop?.code, `${item.customerCount} customer${item.customerCount === 1 ? "" : "s"}`, item.assignedTo ? `Held by ${item.assignedTo.displayName}` : "Unclaimed"].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="portal-item-tags">
        <span className={`incident-severity severity-${item.severity.toLowerCase()}`}>{humanize(item.severity)}</span>
        <span className="incident-status">{humanize(item.status)}</span>
        {!canClaim && <span className="incident-status">{item.teamLabel}</span>}
        {slaLabel(item.sla) && <span className={`portal-sla ${item.sla?.overdue ? "overdue" : ""}`}>{slaLabel(item.sla)}</span>}
      </div>
      <div className="portal-item-actions">
        {canClaim && item.claimable && <button type="button" className="soft-button" disabled={busyId === item.id} onClick={() => onClaim(item)}>{busyId === item.id ? <LoaderCircle size={14} className="spin" /> : <HandHelping size={14} />} Pick up</button>}
        {(item.mine || !canClaim) && <button type="button" className="primary-button" onClick={() => onOpen(item.id)}>Work ticket <ArrowRight size={14} /></button>}
      </div>
    </li>)}</ul> : <div className="incident-report-empty">{empty}</div>}
  </section>;
}
