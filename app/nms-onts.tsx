"use client";

import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, Power, RefreshCw, Unplug } from "lucide-react";
import { PortCustomerPicker } from "@/app/nms-customers";
import { OntMatcher } from "@/app/nms-ont-match";
import { OnuActionDialog, type OnuKind } from "@/app/nms-provisioning";

/**
 * ONTs on an OLT (docs/p7-nms.md §26): counts, PON ports, and the list with
 * light levels and the customer each serves. Filters: offline (fibre lost /
 * power off), weak light, not matched to a customer, one PON port, search.
 */

type Ont = { id: string; port: string; ponIfIndex: number; ontId: number; serial: string | null; description: string | null; status: string; statusSince: string; lastDownCause: string | null; lastDownCode: number | null;
  rxDbm: number | null; txDbm: number | null; temperatureC: number | null; lightAt: string | null; matchedBy: string | null; customer: { id: string; accountRef: string; name: string | null } | null };
type Pon = { ifIndex: number; name: string; total: number; online: number; offline: number; los: number; worstRx: number | null };
type View = { isOlt: boolean; lastRead: { status: string | null; light: string | null; config: string | null };
  summary: { total?: number; online?: number; offline?: number; los?: number; dyingGasp?: number; weak?: number; critical?: number; matched?: number }; pons: Pon[]; total: number; onts: Ont[] };
type Filter = "" | "offline" | "los" | "power" | "weak" | "unmatched";

const FILTERS: Array<{ key: Filter; label: string; query: string }> = [
  { key: "", label: "All", query: "" }, { key: "offline", label: "Offline", query: "status=OFFLINE" },
  { key: "los", label: "Lost signal (fibre)", query: "cause=LOS" }, { key: "power", label: "Power off", query: "cause=DYING_GASP" },
  { key: "weak", label: "Weak light", query: "light=weak" }, { key: "unmatched", label: "No customer", query: "unmatched=1" },
];
// A read made due by "Refresh now" carries the year 2000 until the poller has run it.
const pending = (iso: string | null) => !!iso && iso.startsWith("2000-");
const ago = (iso: string | null) => {
  if (!iso) return "not yet";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const lightTone = (rx: number | null) => (rx === null ? "" : rx > -25 ? "tone-ok-ink" : rx > -27 ? "tone-warn-ink" : "tone-bad-ink");
const CAUSE: Record<string, string> = { LOS: "Lost signal", DYING_GASP: "Power off", OTHER: "Other" };

async function api<T>(path: string): Promise<T> {
  const r = await fetch(path, { credentials: "include" });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export function OntPanel({ deviceId, canOperate, reloadKey }: { deviceId: string; canOperate: boolean; reloadKey?: unknown }) {
  const [filter, setFilter] = useState<Filter>("");
  const [pon, setPon] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [v, setV] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [matching, setMatching] = useState(false);
  const [change, setChange] = useState<{ kind: OnuKind; ont: Ont } | null>(null);
  const load = useCallback(async () => {
    const p = new URLSearchParams(FILTERS.find((f) => f.key === filter)!.query);
    if (pon !== null) p.set("pon", String(pon));
    if (q.trim()) p.set("q", q.trim());
    p.set("limit", "100"); p.set("offset", String(offset));
    try { setV(await api<View>(`/api/nms/devices/${deviceId}/onts?${p}`)); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load ONTs."); }
  }, [deviceId, filter, pon, q, offset]);
  useEffect(() => { const t = setTimeout(() => void load(), q ? 300 : 0); return () => clearTimeout(t); }, [load, q, reloadKey]);
  useEffect(() => { setOffset(0); }, [filter, pon, q]);
  const [refreshing, setRefreshing] = useState(false);
  // "Refresh now": ask the poller to read the OLT at once, then follow until the reads are back.
  const refreshNow = async () => {
    setRefreshing(true); setError("");
    try {
      const r = await fetch(`/api/nms/devices/${deviceId}/onts`, { method: "POST", credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Unable to refresh.");
      for (let i = 0; i < 12; i += 1) {
        await new Promise((r) => setTimeout(r, 5000));
        const view = await api<View>(`/api/nms/devices/${deviceId}/onts?limit=100&offset=${offset}`);
        setV(view);
        if (![view.lastRead.status, view.lastRead.config].some(pending)) break;
      }
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to refresh."); } finally { setRefreshing(false); }
  };

  if (!v) return <section className="nms-onts">{error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading ONTs…</div>}</section>;
  const s = v.summary;
  if (!s.total) return <section className="nms-onts">
    <div className="ops-panel-heading"><div><span className="eyebrow">ONTS</span><h2>No ONTs read yet</h2></div></div>
    <p className="nms-hint">The ONT list is read from the OLT a few minutes after it is up (status every 5 minutes, light every 30 minutes). Huawei OLTs are supported; other makes follow once their walks are in.</p>
  </section>;
  const ponName = pon === null ? null : v.pons.find((p) => p.ifIndex === pon)?.name;

  return <section className="nms-onts">
    <div className="ops-panel-heading"><div><span className="eyebrow">ONTS</span><h2>{s.online} of {s.total} ONTs online</h2></div>
      <small className="nms-sub">{[v.lastRead.status, v.lastRead.light, v.lastRead.config].some(pending) ? <><LoaderCircle size={11} className="spin" aria-hidden /> Reading the OLT now…</>
        : <>Status {ago(v.lastRead.status)} · light {ago(v.lastRead.light)} · serials and names {ago(v.lastRead.config)}</>}</small>
      {canOperate && <button type="button" className="soft-button" disabled={refreshing} title="Read ONT status, light, serials and names from the OLT now" onClick={() => void refreshNow()}>
        {refreshing ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />} Refresh now</button>}
      {canOperate && (s.total ?? 0) > (s.matched ?? 0) && <button type="button" className="soft-button" onClick={() => setMatching(!matching)}>{matching ? "Close matching" : `Match customers (${(s.total ?? 0) - (s.matched ?? 0)} without)`}</button>}</div>
    {matching && <OntMatcher deviceId={deviceId} onDone={() => void load()} />}
    <div className="nms-ont-tiles">
      <button type="button" className={`nms-ont-tile ${filter === "los" ? "active" : ""}`} onClick={() => setFilter(filter === "los" ? "" : "los")}><span><Unplug size={12} aria-hidden /> Lost signal (fibre)</span><strong>{s.los}</strong></button>
      <button type="button" className={`nms-ont-tile ${filter === "power" ? "active" : ""}`} onClick={() => setFilter(filter === "power" ? "" : "power")}><span><Power size={12} aria-hidden /> Power off at customer</span><strong>{s.dyingGasp}</strong></button>
      <button type="button" className={`nms-ont-tile ${filter === "weak" ? "active" : ""}`} onClick={() => setFilter(filter === "weak" ? "" : "weak")}><span>Weak light (≤ −27 dBm)</span><strong>{s.weak}</strong><small>{s.critical} at −28 or worse</small></button>
      <button type="button" className={`nms-ont-tile ${filter === "unmatched" ? "active" : ""}`} onClick={() => setFilter(filter === "unmatched" ? "" : "unmatched")}><span>Matched to customers</span><strong>{s.matched}</strong><small>{(s.total ?? 0) - (s.matched ?? 0)} not matched</small></button>
    </div>

    <details className="nms-pons">
      <summary>{v.pons.length} PON ports{ponName ? ` · showing ${ponName}` : ""}</summary>
      <div className="table-wrap"><table className="data-table"><thead><tr><th>PON port</th><th className="num">ONTs</th><th className="num">Online</th><th className="num">Offline</th><th className="num">Lost signal</th><th className="num">Weakest light</th><th></th></tr></thead>
        <tbody>{v.pons.map((p) => <tr key={p.ifIndex} className={pon === p.ifIndex ? "selected" : ""}>
          <td>{p.name}</td><td className="num">{p.total}</td><td className="num">{p.online}</td><td className="num">{p.offline}</td>
          <td className={`num ${p.los >= 3 ? "tone-bad-ink" : ""}`}>{p.los}</td><td className={`num ${lightTone(p.worstRx)}`}>{p.worstRx === null ? "—" : `${p.worstRx.toFixed(1)} dBm`}</td>
          <td><button type="button" className="text-action" onClick={() => setPon(pon === p.ifIndex ? null : p.ifIndex)}>{pon === p.ifIndex ? "All ports" : "Show"}</button></td></tr>)}</tbody></table></div>
    </details>

    <div className="nms-ont-filters">
      {FILTERS.map((f) => <button key={f.key} type="button" className={`nms-chip ${filter === f.key ? "active" : ""}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>{f.label}</button>)}
      <input id="ont-search" className="text-input" placeholder="Serial, description or customer" value={q} onChange={(e) => setQ(e.target.value)} />
      {pon !== null && <button type="button" className="text-action" onClick={() => setPon(null)}>All PON ports</button>}
    </div>
    {error && <div className="form-error">{error}</div>}
    {!v.onts.length ? <div className="ops-empty">No ONTs match.</div> : <div className="table-wrap"><table className="data-table nms-ont-table">
      <thead><tr><th>Port · ONT</th><th>Serial</th><th>Description</th><th>Status</th><th className="num">Light (rx)</th><th>Customer</th>{canOperate && <th></th>}</tr></thead>
      <tbody>{v.onts.map((o) => <tr key={o.id}>
        <td className="nms-mono">{o.port} · {o.ontId}</td>
        <td className="nms-mono">{o.serial ?? "—"}</td>
        <td className="nms-ont-desc" title={o.description ?? undefined}>{o.description ?? "—"}</td>
        <td>{o.status === "ONLINE" ? <span className="bill-status tone-ok">Online</span> : o.status === "OFFLINE" ? <span className={`bill-status ${o.lastDownCause === "LOS" ? "tone-bad" : "tone-none"}`}>{CAUSE[o.lastDownCause ?? ""] ?? "Offline"}</span> : <span className="bill-status tone-none">{o.status.toLowerCase()}</span>}
          <small className="nms-sub">since {ago(o.statusSince)}</small></td>
        <td className={`num ${lightTone(o.rxDbm)}`}>{o.rxDbm === null ? "—" : `${o.rxDbm.toFixed(2)} dBm`}{o.temperatureC !== null && <small className="nms-sub">{o.temperatureC} °C</small>}</td>
        <td><PortCustomerPicker portId={o.id} patchUrl={`/api/nms/onts/${o.id}`} customer={o.customer} canOperate={canOperate} onChanged={load} />
          {o.matchedBy && o.matchedBy !== "MANUAL" && o.customer && <small className="nms-sub">by {o.matchedBy === "SERIAL" ? "serial" : "description"}</small>}</td>
        {canOperate && <td><select className="text-input nms-ont-change" aria-label={`Change ONU ${o.ontId}`} value="" onChange={(e) => { if (e.target.value) setChange({ kind: e.target.value as OnuKind, ont: o }); }}>
          <option value="">Change…</option><option value="ONU_RENAME">Rename</option><option value="ONU_REBOOT">Reboot</option>
          {o.status === "OFFLINE" ? <option value="ONU_ENABLE">Enable</option> : <option value="ONU_DISABLE">Disable</option>}<option value="ONU_REMOVE">Remove</option></select></td>}
      </tr>)}</tbody></table></div>}
    {change && <OnuActionDialog deviceId={deviceId} kind={change.kind} ontId={change.ont.id} serial={change.ont.serial ?? undefined} defaultName={change.ont.description} onClose={() => setChange(null)} />}
    {v.total > 100 && <div className="nms-ont-pages"><button type="button" className="text-action" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>Previous</button>
      <span className="nms-sub">{offset + 1}–{Math.min(offset + 100, v.total)} of {v.total}</span>
      <button type="button" className="text-action" disabled={offset + 100 >= v.total} onClick={() => setOffset(offset + 100)}>Next</button></div>}
  </section>;
}
