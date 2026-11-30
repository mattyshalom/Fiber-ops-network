"use client";

import { useCallback, useEffect, useState } from "react";
import { LoaderCircle, RefreshCw, X } from "lucide-react";

/**
 * Routing neighbours and SNMP traps (docs/p13-operations-platform-plan.md T8). BGP peers and OSPF
 * neighbours as the routers report them, the traps received, and how to point devices at the
 * receiver. Reads only.
 */

type Neighbor = { id: string; device: { id: string; name: string }; protocol: string; peer: string; remoteAs: number | null; routerId: string | null; state: string; stateSince: string;
  adminDown: boolean; establishedSec: number | null; lastError: string | null; everUp: boolean; seenAt: string; up: boolean };
type Trap = { id: string; device: { id: string; name: string }; receivedAt: string; trapOid: string; name: string | null; action: string; varbinds: Array<{ oid: string; value: string }> };
type Data = {
  neighbors: Neighbor[]; traps: Trap[];
  receiver: { running: boolean; port: number | null; startedAt: string | null; lastAt?: string | null; accepted?: number; rejected?: number; recentRejected?: Array<{ address: string; at: string; why: string }> };
  devices: Array<{ id: string; name: string; kind: string; v2c: boolean; trapsToday: number }>;
};
type Tab = "neighbors" | "traps" | "setup";

const ACTION: Record<string, string> = { POLL: "Device read at once", ONTS: "ONU status read at once", NEIGHBORS: "Neighbours read at once", NONE: "Recorded" };
const STATE_LABEL: Record<string, string> = { established: "Established", idle: "Idle", connect: "Connect", active: "Active", opensent: "OpenSent", openconfirm: "OpenConfirm",
  full: "Full", twoWay: "2-Way", down: "Down", init: "Init", attempt: "Attempt", exchangeStart: "ExStart", exchange: "Exchange", loading: "Loading", gone: "No longer listed", unknown: "Unknown" };
const ago = (iso: string | null | undefined) => {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const duration = (s: number | null) => (s === null ? "" : s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`);

export function RoutingPanel({ canOperate, onClose, onOpenDevice }: { canOperate: boolean; onClose: () => void; onOpenDevice: (deviceId: string) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<Tab>("neighbors");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/nms/routing", { credentials: "include" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { error?: string }).error ?? "Unable to load.");
      setData(d as Data); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 20_000); return () => clearInterval(t); }, [load]);
  const readNow = async (deviceId: string) => {
    setBusy(deviceId); setError("");
    try {
      const r = await fetch("/api/nms/routing", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "read", deviceId }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "That did not work.");
      await new Promise((res) => setTimeout(res, 25_000)); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); } finally { setBusy(""); }
  };
  const down = data?.neighbors.filter((n) => !n.up && n.everUp && !n.adminDown).length ?? 0;
  const routers = [...new Map((data?.neighbors ?? []).map((n) => [n.device.id, n.device])).values()];

  return <section className="panel ops-panel nms-bw nms-routing" aria-label="Routing and traps">
    <div className="ops-panel-heading"><div><span className="eyebrow">ROUTING &amp; TRAPS</span><h2>{data ? (down ? `${down} neighbour${down === 1 ? "" : "s"} down` : data.neighbors.length ? "All neighbours up" : "Routing and traps") : "Routing and traps"}</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <div className="nms-tabs" role="tablist">
      {([["neighbors", `BGP / OSPF (${data?.neighbors.length ?? 0})`], ["traps", `Traps (${data?.traps.length ?? 0})`], ["setup", "Set up traps"]] as Array<[Tab, string]>).map(([k, label]) =>
        <button key={k} type="button" role="tab" aria-selected={tab === k} className={`nms-chip ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{label}</button>)}
    </div>
    {error && <div className="form-error">{error}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div> : <>
      {tab === "neighbors" && (!data.neighbors.length
        ? <div className="ops-empty">No BGP or OSPF neighbours reported. Routers are asked every 30 minutes through the standard BGP4-MIB and OSPF-MIB; a router that does not run BGP / OSPF, or whose SNMP does not publish these tables, shows none.</div>
        : <>
          {canOperate && <div className="nms-ont-filters">{routers.map((r) => <button key={r.id} type="button" className="soft-button" disabled={busy === r.id} onClick={() => void readNow(r.id)}>
            {busy === r.id ? <LoaderCircle size={12} className="spin" /> : <RefreshCw size={12} />} Read {r.name} now</button>)}</div>}
          <div className="table-wrap"><table className="data-table">
            <thead><tr><th>Router</th><th>Protocol</th><th>Neighbour</th><th>AS / router id</th><th>State</th><th>Since</th></tr></thead>
            <tbody>{data.neighbors.map((n) => <tr key={n.id}>
              <td><button type="button" className="text-action" onClick={() => onOpenDevice(n.device.id)}>{n.device.name}</button></td>
              <td>{n.protocol}</td><td className="nms-mono">{n.peer}</td>
              <td className="nms-mono">{n.protocol === "BGP" ? (n.remoteAs !== null ? `AS ${n.remoteAs}` : "—") : n.routerId ?? "—"}</td>
              <td><span className={`bill-status ${n.up ? "tone-ok" : n.adminDown || !n.everUp ? "tone-none" : "tone-bad"}`}>{STATE_LABEL[n.state] ?? n.state}</span>
                {n.adminDown && <small className="nms-sub">stopped by an administrator</small>}{!n.up && !n.everUp && !n.adminDown && <small className="nms-sub">never up (not alarmed)</small>}
                {n.lastError && <small className="nms-sub">last error {n.lastError}</small>}</td>
              <td><small>{n.up && n.establishedSec !== null ? `up ${duration(n.establishedSec)}` : ago(n.stateSince)}</small></td>
            </tr>)}</tbody></table></div>
          <p className="nms-hint">A neighbour that was up and drops (BGP not established, OSPF below 2-Way, or no longer listed) raises one major alarm per router and protocol, cleared when all are back.</p>
        </>)}

      {tab === "traps" && (!data.traps.length
        ? <div className="ops-empty">No traps received{data.receiver.running ? "" : " (the trap receiver is not running)"}. See Set up traps.</div>
        : <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Received</th><th>Device</th><th>Trap</th><th>Values</th><th>What FiberOps did</th></tr></thead>
          <tbody>{data.traps.map((t) => <tr key={t.id}>
            <td><small>{new Date(t.receivedAt).toLocaleString()}</small></td>
            <td><button type="button" className="text-action" onClick={() => onOpenDevice(t.device.id)}>{t.device.name}</button></td>
            <td>{t.name ?? <span className="nms-mono">{t.trapOid}</span>}{t.name && <small className="nms-sub nms-mono">{t.trapOid}</small>}</td>
            <td className="nms-trap-values"><small className="nms-mono">{t.varbinds.slice(0, 4).map((v) => `${v.oid.split(".").slice(-3).join(".")}=${v.value}`).join("  ") || "—"}{t.varbinds.length > 4 ? ` +${t.varbinds.length - 4}` : ""}</small></td>
            <td><small>{ACTION[t.action] ?? t.action}</small></td>
          </tr>)}</tbody></table></div>)}

      {tab === "setup" && <div className="nms-routing-setup">
        <p><span className={`bill-status ${data.receiver.running ? "tone-ok" : "tone-none"}`}>{data.receiver.running ? "Receiver running" : "Receiver not running"}</span>
          {data.receiver.running && data.receiver.port && <small className="nms-sub">listening on UDP {data.receiver.port}{data.receiver.port !== 162 ? " (Docker maps the server's UDP 162 to it)" : ""}</small>}
          {data.receiver.accepted !== undefined && <small className="nms-sub">{data.receiver.accepted} accepted, {data.receiver.rejected} turned away · last {ago(data.receiver.lastAt)}</small>}</p>
        {data.receiver.recentRejected && data.receiver.recentRejected.length > 0 && <div className="table-wrap"><table className="data-table"><thead><tr><th>Turned away from</th><th>Why</th><th>When</th></tr></thead>
          <tbody>{data.receiver.recentRejected.map((r) => <tr key={r.address}><td className="nms-mono">{r.address}</td><td>{r.why}</td><td><small>{ago(r.at)}</small></td></tr>)}</tbody></table></div>}
        <p className="nms-hint">Traps make FiberOps read a device at once: ONU losses on an OLT appear in seconds, a port or BGP change at once. A trap is accepted only from a monitored device&apos;s management address, using that device&apos;s own SNMP v2c community. Send traps over the management network only.</p>
        <h3 className="nms-olt-h">On a MikroTik (RouterOS)</h3>
        <pre className="nms-prov-commands">{"/snmp set trap-version=2 trap-community=<the device's community in FiberOps> trap-target=<FiberOps server> trap-generators=interfaces,start-trap"}</pre>
        <h3 className="nms-olt-h">On the VSOL OLT</h3>
        <pre className="nms-prov-commands">{"configure terminal\nsnmp-server host <FiberOps server> version 2c <the device's community in FiberOps>\nexit\nwrite"}</pre>
        <p className="nms-hint">The VSOL line follows its command reference and is not checked on your firmware: if it is refused, ask VSOL for the trap host command of your version.</p>
        <div className="table-wrap"><table className="data-table"><thead><tr><th>Device</th><th>Type</th><th>Traps can be accepted</th><th className="num">Traps today</th></tr></thead>
          <tbody>{data.devices.map((d) => <tr key={d.id}><td>{d.name}</td><td>{d.kind.toLowerCase()}</td>
            <td>{d.v2c ? "Yes (v2c)" : <span className="nms-sub">No: needs SNMP v2c in FiberOps</span>}</td><td className="num">{d.trapsToday}</td></tr>)}</tbody></table></div>
      </div>}
    </>}
  </section>;
}
