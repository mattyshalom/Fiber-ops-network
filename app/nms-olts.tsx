"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { Cpu, LoaderCircle, Power, RefreshCw, Thermometer, Unplug, X } from "lucide-react";
import { TimeSeriesChart, rangeLabel } from "@/app/nms-charts";

/**
 * OLT dashboard (docs/p13-operations-platform-plan.md T4): all OLTs at once — ONT totals, PON
 * port use, weak light, offline ONUs, parts and temperatures (ENTITY-MIB where the OLT has it)
 * and history. Reads only: "Refresh now" asks the poller to read the OLT again, nothing more.
 */

type Customer = { id: string; accountRef: string; name: string | null } | null;
type HardwareItem = { index: number; kind: string; name: string; model: string | null; description: string | null; serial: string | null; hardware: string | null; firmware: string | null; software: string | null };
type Hardware = { at: string; supported: boolean; complete: boolean; items: HardwareItem[]; ports: number; temperatures: Array<{ index: number; name: string; value: number }> };
type Counts = { total: number; online: number; offline: number; los: number; dyingGasp: number; weak: number; critical: number; matched: number };
type Olt = { id: string; name: string; vendor: string | null; model: string | null; state: string; stateSince: string; site: { id: string; code: string; name: string } | null; uptimeSeconds: number | null;
  cpuPct: number | null; memoryPct: number | null; snmp: boolean; counts: Counts; waiting: number; ponPorts: number; ponPortsInUse: number; fullest: number; temperatureC: number | null;
  hardware: Hardware | null; hardwareAt: string | null; lastRead: { status: string | null; light: string | null; hardware: string | null } };
type Pon = { deviceId: string; olt: string; interfaceId: string | null; ifIndex: number; name: string; capacity: number; total: number; online: number; offline: number; los: number; powerOff: number; weak: number; used: number; worstRx: number | null; averageRx: number | null };
type Weak = { id: string; deviceId: string; olt: string; port: string; ontId: number; serial: string | null; description: string | null; rxDbm: number | null; txDbm: number | null; lightAt: string | null; customer: Customer };
type Offline = { id: string; deviceId: string; olt: string; port: string; ontId: number; serial: string | null; description: string | null; since: string; cause: string | null; customer: Customer };
type Totals = { olts: number; up: number; down: number; onts: number; online: number; offline: number; los: number; dyingGasp: number; weak: number; critical: number; matched: number; waiting: number; ponPorts: number; nearlyFull: number };
type Data = { olts: Olt[]; totals: Totals | null; pons: Pon[]; weak: Weak[]; offline: Offline[] };
type Tab = "olts" | "pons" | "weak" | "offline";

const CAUSE: Record<string, string> = { LOS: "Lost signal (fibre)", DYING_GASP: "Power off", OTHER: "Other" };
const STATE_TONE: Record<string, string> = { UP: "tone-ok", DOWN: "tone-bad", DEGRADED: "tone-warn" };
const RANGES = [24, 168, 720, 2160];
const lightTone = (rx: number | null) => (rx === null ? "" : rx > -25 ? "tone-ok-ink" : rx > -27 ? "tone-warn-ink" : "tone-bad-ink");
const dbm = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)} dBm`);
const count = (v: number) => String(Math.round(v));
const ago = (iso: string | null) => {
  if (!iso) return "not yet";
  if (iso.startsWith("2000-")) return "reading now…";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const uptime = (s: number | null) => (s === null ? "—" : s >= 86400 ? `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);
const who = (c: Customer) => (c ? (c.name ? `${c.name} · ${c.accountRef}` : c.accountRef) : "—");

async function fetchFleet() {
  const r = await fetch("/api/nms/olts", { credentials: "include" });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Unable to load the OLTs.");
  return d as Data;
}

export function OltDashboard({ canOperate, onClose, onOpenDevice }: { canOperate: boolean; onClose: () => void; onOpenDevice: (deviceId: string, interfaceId?: string | null) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("olts");
  const [open, setOpen] = useState<string | null>(null);
  const [hours, setHours] = useState(168);
  const [reloadKey, setReloadKey] = useState(0);
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [ponFilter, setPonFilter] = useState<"attention" | "all">("attention");
  const [cause, setCause] = useState<"" | "LOS" | "DYING_GASP">("");

  const load = useCallback(async () => {
    try {
      const d = await fetchFleet();
      setData(d); setError("");
      setOpen((cur) => cur ?? (d.olts.length === 1 ? d.olts[0].id : null));
      return d;
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load the OLTs."); return null; }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]);

  const refreshNow = async (id: string) => {
    setRefreshing(id); setError("");
    try {
      const r = await fetch(`/api/nms/devices/${id}/onts`, { method: "POST", credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Unable to refresh.");
      // The poller picks it up within a minute; follow until the status read is back.
      for (let i = 0; i < 18; i += 1) {
        await new Promise((res) => setTimeout(res, 5000));
        const olt = (await load())?.olts.find((o) => o.id === id);
        if (olt && !olt.lastRead.status?.startsWith("2000-") && !olt.lastRead.hardware?.startsWith("2000-")) break;
      }
      setReloadKey((k) => k + 1); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to refresh."); } finally { setRefreshing(null); }
  };

  const t = data?.totals;
  const pons = (data?.pons ?? []).filter((p) => ponFilter === "all" || p.los > 0 || p.offline > 0 || p.weak > 0 || p.used >= 85);
  const offline = (data?.offline ?? []).filter((o) => !cause || o.cause === cause);

  return <section className="panel ops-panel nms-bw nms-olt-dash" aria-label="OLT dashboard">
    <div className="ops-panel-heading">
      <div><span className="eyebrow">OLTS</span><h2>{t ? `${t.online} of ${t.onts} ONUs online on ${t.olts} OLT${t.olts === 1 ? "" : "s"}` : "OLT dashboard"}</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
    {error && <div className="form-error">{error}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading OLTs…</div>
      : !data.olts.length ? <div className="ops-empty">No OLTs yet. Add your OLT as a device of type OLT, with SNMP, and it appears here.</div>
      : <>
        <div className="nms-ont-tiles nms-olt-tiles">
          <div className="nms-ont-tile"><span>OLTs up</span><strong>{t!.up} / {t!.olts}</strong>{t!.down > 0 && <small className="tone-bad-ink">{t!.down} down</small>}</div>
          <div className="nms-ont-tile"><span>ONUs online</span><strong>{t!.online}</strong><small>{t!.onts ? Math.round((t!.online / t!.onts) * 100) : 0} % of {t!.onts}</small></div>
          <button type="button" className="nms-ont-tile" onClick={() => { setTab("offline"); setCause("LOS"); }}><span><Unplug size={12} aria-hidden /> Lost signal (fibre)</span><strong className={t!.los ? "tone-bad-ink" : ""}>{t!.los}</strong></button>
          <button type="button" className="nms-ont-tile" onClick={() => { setTab("offline"); setCause("DYING_GASP"); }}><span><Power size={12} aria-hidden /> Power off at customer</span><strong>{t!.dyingGasp}</strong></button>
          <button type="button" className="nms-ont-tile" onClick={() => setTab("weak")}><span>Weak light (≤ −27 dBm)</span><strong className={t!.weak ? "tone-warn-ink" : ""}>{t!.weak}</strong><small>{t!.critical} at −28 or worse</small></button>
          <button type="button" className="nms-ont-tile" onClick={() => { setTab("pons"); setPonFilter("all"); }}><span>PON ports in use</span><strong>{data.pons.filter((p) => p.total > 0).length}</strong><small>{t!.nearlyFull ? `${t!.nearlyFull} at 85 % or more` : "none nearly full"}</small></button>
          <div className="nms-ont-tile"><span>Not matched to customers</span><strong>{t!.onts - t!.matched}</strong>{t!.waiting > 0 && <small>{t!.waiting} new ONU{t!.waiting === 1 ? "" : "s"} to review</small>}</div>
        </div>

        <div className="nms-tabs" role="tablist">
          {([["olts", `OLTs (${data.olts.length})`], ["pons", "PON ports"], ["weak", `Weak light (${t!.weak})`], ["offline", `Offline ONUs (${t!.offline})`]] as Array<[Tab, string]>).map(([k, label]) =>
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`nms-chip ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{label}</button>)}
        </div>

        {tab === "olts" && <div className="table-wrap"><table className="data-table nms-olt-table">
          <thead><tr><th>OLT</th><th>State</th><th className="num">ONUs online</th><th className="num">Lost signal</th><th className="num">Power off</th><th className="num">Weak</th><th className="num">PON ports</th><th className="num">Temp.</th><th>Last read</th><th></th></tr></thead>
          <tbody>{data.olts.map((o) => <Fragment key={o.id}>
            <tr className={open === o.id ? "selected" : ""}>
              <td><button type="button" className="text-action" onClick={() => setOpen(open === o.id ? null : o.id)} aria-expanded={open === o.id}><strong>{o.name}</strong></button>
                <small className="nms-sub">{[o.vendor, o.model, o.site?.code].filter(Boolean).join(" · ") || "—"}</small></td>
              <td><span className={`bill-status ${STATE_TONE[o.state] ?? "tone-none"}`}>{o.state.toLowerCase()}</span><small className="nms-sub">since {ago(o.stateSince)}</small></td>
              <td className="num">{o.counts.online} / {o.counts.total}</td>
              <td className={`num ${o.counts.los ? "tone-bad-ink" : ""}`}>{o.counts.los}</td>
              <td className="num">{o.counts.dyingGasp}</td>
              <td className={`num ${o.counts.weak ? "tone-warn-ink" : ""}`}>{o.counts.weak}</td>
              <td className="num">{o.ponPortsInUse} / {o.ponPorts}{o.fullest >= 85 && <small className="nms-sub tone-warn-ink">fullest {o.fullest} %</small>}</td>
              <td className="num">{o.temperatureC === null ? "—" : `${Math.round(o.temperatureC)} °C`}</td>
              <td><small>status {ago(o.lastRead.status)}<br />light {ago(o.lastRead.light)}</small></td>
              <td className="nms-ipam-actions">
                <button type="button" className="text-action" onClick={() => onOpenDevice(o.id)}>ONU list</button>
                {canOperate && <button type="button" className="text-action" disabled={refreshing === o.id} onClick={() => void refreshNow(o.id)} title="Read status, light, parts and temperatures from this OLT now">
                  {refreshing === o.id ? <LoaderCircle size={12} className="spin" /> : <RefreshCw size={12} />} Refresh</button>}
              </td>
            </tr>
            {open === o.id && <tr className="nms-olt-detail-row"><td colSpan={10}><OltDetail olt={o} pons={data.pons.filter((p) => p.deviceId === o.id)} hours={hours} setHours={setHours} reloadKey={reloadKey} onOpenDevice={onOpenDevice} /></td></tr>}
          </Fragment>)}</tbody></table></div>}

        {tab === "pons" && <>
          <div className="nms-ont-filters">
            <button type="button" className={`nms-chip ${ponFilter === "attention" ? "active" : ""}`} onClick={() => setPonFilter("attention")}>Needing attention</button>
            <button type="button" className={`nms-chip ${ponFilter === "all" ? "active" : ""}`} onClick={() => setPonFilter("all")}>All ports ({data.pons.length})</button>
            <small className="nms-sub">Use is ONUs registered against the port&apos;s limit (128 on GPON, 64 on EPON); light is what the ONUs receive.</small>
          </div>
          {!pons.length ? <div className="ops-empty">No PON port has lost signal, offline or weak ONUs, and none is nearly full.</div> : <PonTable pons={pons} showOlt={data.olts.length > 1} onOpenDevice={onOpenDevice} />}
        </>}

        {tab === "weak" && (!data.weak.length ? <div className="ops-empty">No online ONU receives −27 dBm or less.</div> : <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Where</th><th>Serial</th><th>Description</th><th>Customer</th><th className="num">Received</th><th className="num">Sent</th><th>Read</th></tr></thead>
          <tbody>{data.weak.map((w) => <tr key={w.id}>
            <td className="nms-mono"><button type="button" className="text-action" onClick={() => onOpenDevice(w.deviceId)}>{data.olts.length > 1 ? `${w.olt} · ` : ""}{w.port} · {w.ontId}</button></td>
            <td className="nms-mono">{w.serial ?? "—"}</td><td className="nms-ont-desc" title={w.description ?? undefined}>{w.description ?? "—"}</td><td>{who(w.customer)}</td>
            <td className={`num ${lightTone(w.rxDbm)}`}>{dbm(w.rxDbm)}</td><td className="num">{dbm(w.txDbm)}</td><td><small>{ago(w.lightAt)}</small></td>
          </tr>)}</tbody></table>
          {data.weak.length >= 100 && <p className="nms-hint">The 100 weakest are shown.</p>}</div>)}

        {tab === "offline" && <>
          <div className="nms-ont-filters">
            {([["", "All"], ["LOS", "Lost signal (fibre)"], ["DYING_GASP", "Power off"]] as Array<[typeof cause, string]>).map(([k, label]) =>
              <button key={k || "all"} type="button" className={`nms-chip ${cause === k ? "active" : ""}`} onClick={() => setCause(k)}>{label}</button>)}
            <small className="nms-sub">Most recent first. Many on one PON port at once usually means a fibre or splitter fault, not customers.</small>
          </div>
          {!offline.length ? <div className="ops-empty">No ONUs offline{cause ? " for this reason" : ""}.</div> : <div className="table-wrap"><table className="data-table">
            <thead><tr><th>Where</th><th>Serial</th><th>Description</th><th>Customer</th><th>Why</th><th>Offline since</th></tr></thead>
            <tbody>{offline.map((o) => <tr key={o.id}>
              <td className="nms-mono"><button type="button" className="text-action" onClick={() => onOpenDevice(o.deviceId)}>{data.olts.length > 1 ? `${o.olt} · ` : ""}{o.port} · {o.ontId}</button></td>
              <td className="nms-mono">{o.serial ?? "—"}</td><td className="nms-ont-desc" title={o.description ?? undefined}>{o.description ?? "—"}</td><td>{who(o.customer)}</td>
              <td><span className={`bill-status ${o.cause === "LOS" ? "tone-bad" : "tone-none"}`}>{CAUSE[o.cause ?? ""] ?? "Offline"}</span></td>
              <td><small>{new Date(o.since).toLocaleString()} · {ago(o.since)}</small></td>
            </tr>)}</tbody></table>
            {data.offline.length >= 200 && <p className="nms-hint">The 200 most recent are shown; the ONU list of each OLT has them all.</p>}</div>}
        </>}
      </>}
  </section>;
}

function PonTable({ pons, showOlt, onOpenDevice }: { pons: Pon[]; showOlt: boolean; onOpenDevice: (deviceId: string, interfaceId?: string | null) => void }) {
  return <div className="table-wrap"><table className="data-table">
    <thead><tr><th>PON port</th><th>Use</th><th className="num">Online</th><th className="num">Offline</th><th className="num">Lost signal</th><th className="num">Power off</th><th className="num">Weak</th><th className="num">Average light</th><th className="num">Weakest</th></tr></thead>
    <tbody>{pons.map((p) => <tr key={`${p.deviceId}:${p.ifIndex}`}>
      <td className="nms-mono"><button type="button" className="text-action" onClick={() => onOpenDevice(p.deviceId, p.interfaceId)}>{showOlt ? `${p.olt} · ` : ""}{p.name}</button></td>
      <td className="nms-ipam-use"><span className="nms-ipam-bar" role="img" aria-label={`${p.used} % used`}><span style={{ width: `${Math.min(100, p.used)}%` }} className={p.used >= 95 ? "bad" : p.used >= 85 ? "warn" : ""} /></span><small>{p.total} / {p.capacity} · {p.used} %</small></td>
      <td className="num">{p.online}</td><td className="num">{p.offline}</td>
      <td className={`num ${p.los >= 3 ? "tone-bad-ink" : ""}`}>{p.los}</td><td className="num">{p.powerOff}</td>
      <td className={`num ${p.weak ? "tone-warn-ink" : ""}`}>{p.weak}</td>
      <td className={`num ${lightTone(p.averageRx)}`}>{dbm(p.averageRx)}</td><td className={`num ${lightTone(p.worstRx)}`}>{dbm(p.worstRx)}</td>
    </tr>)}</tbody></table></div>;
}

function OltDetail({ olt, pons, hours, setHours, reloadKey, onOpenDevice }: { olt: Olt; pons: Pon[]; hours: number; setHours: (h: number) => void; reloadKey: number; onOpenDevice: (deviceId: string, interfaceId?: string | null) => void }) {
  const hw = olt.hardware;
  const parts = hw?.items.filter((i) => i.kind !== "Sensor") ?? [];
  return <div className="nms-olt-detail">
    <div className="nms-olt-facts">
      <span><Cpu size={12} aria-hidden /> CPU {olt.cpuPct === null ? "not reported" : `${Math.round(olt.cpuPct)} %`}{olt.memoryPct !== null && ` · memory ${Math.round(olt.memoryPct)} %`}</span>
      <span><Thermometer size={12} aria-hidden /> {olt.temperatureC === null ? "Temperature not reported" : `Hottest ${Math.round(olt.temperatureC)} °C`}</span>
      <span>Up {uptime(olt.uptimeSeconds)}</span>
      {olt.site && <span>At {olt.site.code} · {olt.site.name}</span>}
    </div>

    <div className="nms-olt-range">
      <span className="field-label">History</span>
      {RANGES.map((h) => <button key={h} type="button" className={`nms-chip ${hours === h ? "active" : ""}`} onClick={() => setHours(h)}>{rangeLabel(h)}</button>)}
    </div>
    <div className="nms-olt-charts">
      <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={olt.id} title="ONUs online and offline" eyebrow="ONUS" hours={hours} reloadKey={reloadKey} compact height={170}
        series={[{ key: "on", label: "Online", metric: "ontOnline", tone: "a" }, { key: "off", label: "Offline", metric: "ontOffline", tone: "b" }]} format={count} /></section>
      <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={olt.id} title="Offline: lost signal and power off" eyebrow="WHY" hours={hours} reloadKey={reloadKey} compact height={170}
        series={[{ key: "los", label: "Lost signal", metric: "ontLos", tone: "a" }, { key: "pwr", label: "Power off", metric: "ontPowerOff", tone: "b" }]} format={count} /></section>
      <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={olt.id} title="ONUs with weak light (≤ −27 dBm)" eyebrow="LIGHT" hours={hours} reloadKey={reloadKey} compact height={170}
        series={[{ key: "weak", label: "Weak light", metric: "ontWeak", tone: "a" }]} format={count} /></section>
      {olt.temperatureC !== null && <section className="nms-widget nms-graph-widget"><TimeSeriesChart deviceId={olt.id} title="Temperature (hottest sensor)" eyebrow="HEALTH" hours={hours} reloadKey={reloadKey} compact height={170}
        series={[{ key: "temp", label: "Temperature", metric: "temperatureC", tone: "a" }]} format={(v) => `${Math.round(v)} °C`} /></section>}
    </div>
    <p className="nms-hint">History starts when this version first reads the OLT; it is kept like the other graphs (hourly for 90 days, daily for two years).</p>

    <h3 className="nms-olt-h">PON ports</h3>
    {pons.length ? <PonTable pons={[...pons].sort((a, b) => a.ifIndex - b.ifIndex)} showOlt={false} onOpenDevice={onOpenDevice} /> : <div className="ops-empty">No ONUs read from this OLT yet.</div>}

    <h3 className="nms-olt-h">Parts{hw ? <small className="nms-sub"> read {ago(hw.at)}</small> : null}</h3>
    {!hw ? <div className="ops-empty">Not read yet: parts and temperatures are read every 15 minutes while the OLT is up.</div>
      : !hw.supported ? <div className="ops-empty">This OLT does not list its parts over SNMP (the standard ENTITY-MIB table). Its ONUs and PON ports are still read.</div>
      : <>
        {hw.temperatures.length > 0 && <div className="nms-olt-temps">{hw.temperatures.slice(0, 12).map((x) => <span key={x.index} className="nms-chip">{x.name}: <strong>{x.value} °C</strong></span>)}</div>}
        {parts.length ? <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Part</th><th>Name</th><th>Model</th><th>Serial</th><th>Firmware / software</th></tr></thead>
          <tbody>{parts.map((p) => <tr key={p.index}>
            <td>{p.kind}</td><td>{p.name}{p.description && p.description !== p.name && <small className="nms-sub">{p.description}</small>}</td>
            <td className="nms-mono">{p.model ?? "—"}</td><td className="nms-mono">{p.serial ?? "—"}</td>
            <td><small>{[p.firmware, p.software, p.hardware && `hw ${p.hardware}`].filter(Boolean).join(" · ") || "—"}</small></td>
          </tr>)}</tbody></table></div> : <div className="ops-empty">No parts listed.</div>}
        {hw.ports > 0 && <p className="nms-hint">{hw.ports} ports and optical modules are listed by the OLT as well (not shown).</p>}
      </>}
  </div>;
}
