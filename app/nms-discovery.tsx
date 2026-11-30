"use client";

import { useCallback, useEffect, useState } from "react";
import { CopyX, History, KeyRound, LoaderCircle, Radar, RefreshCw, RotateCcw, X } from "lucide-react";
import { OnuActionDialog } from "@/app/nms-provisioning";
import { PortCustomerPicker } from "@/app/nms-customers";

/**
 * ONU discovery (docs/p13-operations-platform-plan.md T2): ONUs waiting unregistered on a PON
 * port, new ONTs with no customer, duplicate serials, and the ONT list's history. Reads only;
 * registering an ONU on the OLT from here comes with provisioning (T5).
 */

type Customer = { id: string; accountRef: string; name: string | null };
type Olt = { id: string; name: string; state: string; make: string | null; waitingList: boolean; newOnts: boolean; lastRead: string | null; watchingSince: string | null };
type Discovery = {
  id: string; deviceId: string; serial: string; source: string; stage: string; findState: number | null; maker: string | null; model: string | null; firmware: string | null; loid: string | null;
  firstSeenAt: string; lastSeenAt: string; reviewedAt: string | null; reviewNote: string | null; needsAttention: boolean; port: string | null;
  device: { name: string }; intendedCustomer: Customer | null;
  ont: { id: string; ontId: number; status: string; rxDbm: number | null; description: string | null; customer: Customer | null } | null;
};
type Duplicate = { serial: string; onts: Array<{ id: string; device: string; port: string | null; ontId: number; status: string; seenAt: string; customer: Customer | null }> };
type Event = { id: string; kind: string; at: string; detail: string | null; serial: string | null; device: string; port: string | null; ontId: number; customer: Customer | null };
type Data = { olts: Olt[]; discoveries: Discovery[]; duplicates: Duplicate[]; history: Event[]; attention: number };

const KIND: Record<string, string> = { REGISTERED: "Registered", SERIAL_CHANGED: "Replaced (new serial)", MOVED: "Moved", REMOVED: "Removed from the OLT" };
const when = (iso: string | null) => {
  if (!iso) return "never";
  if (iso.startsWith("2000-")) return "reading now…";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export function DiscoveryPanel({ canOperate, onClose, onOpenDevice }: { canOperate: boolean; onClose: () => void; onOpenDevice: (deviceId: string) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [showDone, setShowDone] = useState(false);
  const [register, setRegister] = useState<Discovery | null>(null);
  const load = useCallback(async () => { try { setData(await call<Data>("/api/nms/discovery")); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); } }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30_000); return () => clearInterval(t); }, [load]);
  const act = async (key: string, body: Record<string, unknown>) => {
    setBusy(key); setError("");
    try { await call("/api/nms/discovery", { method: "POST", body: JSON.stringify(body) }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "That did not work."); }
    finally { setBusy(""); }
  };
  const dismiss = (d: Discovery) => {
    const note = window.prompt(`Dismiss ${d.serial}? Say why (optional), e.g. "test ONU", "neighbour's network".`, "");
    if (note !== null) void act(d.id, { action: "dismiss", id: d.id, note: note.trim() || undefined });
  };

  if (!data) return <section className="panel ops-panel nms-bw nms-discovery" aria-label="ONU discovery">
    <Heading onClose={onClose} />{error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>}
  </section>;
  const waiting = data.discoveries.filter((d) => d.stage === "UNREGISTERED" && !d.reviewedAt);
  const fresh = data.discoveries.filter((d) => d.stage === "REGISTERED" && d.needsAttention);
  const done = data.discoveries.filter((d) => !d.needsAttention && !(d.stage === "UNREGISTERED" && !d.reviewedAt));
  return <section className="panel ops-panel nms-bw nms-discovery" aria-label="ONU discovery">
    <Heading onClose={onClose} attention={data.attention} />
    {error && <div className="form-error" role="alert">{error}</div>}

    <div className="nms-disc-olts">{!data.olts.length ? <p className="nms-hint">No OLTs are monitored yet.</p> : data.olts.map((o) => <div key={o.id} className="nms-disc-olt">
      <button type="button" className="text-action" onClick={() => onOpenDevice(o.id)}>{o.name}</button>
      <span className="nms-sub">{o.make ?? "Unknown make"} · {o.state.toLowerCase()}</span>
      <span className="nms-sub">{o.waitingList ? `Waiting list read ${when(o.lastRead)}` : o.newOnts ? `Waiting list not read for ${o.make} OLTs yet (not checked on a real one); new ONTs are still noticed` : "This make's ONT tables are not supported yet"}</span>
      {o.newOnts && <span className="nms-sub">{o.watchingSince ? `Watching for new ONTs since ${new Date(o.watchingSince).toLocaleDateString()}` : "Starts watching at the next serial read"}</span>}
      {canOperate && o.newOnts && <button type="button" className="soft-button" disabled={busy === o.id} onClick={() => void act(o.id, { action: "refresh", deviceId: o.id })}><RefreshCw size={12} className={busy === o.id ? "spin" : ""} /> Read now</button>}
    </div>)}</div>

    <h3 className="nms-disc-title">Waiting to be registered <span className="nms-sub">{waiting.length}</span></h3>
    {!waiting.length ? <p className="nms-hint">No ONU is waiting. An ONU plugged into a PON port but not registered on the OLT shows here within a minute, with an alarm.</p>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr><th>OLT · port</th><th>Serial</th><th>Model · firmware</th><th>LOID</th><th>Seen</th><th>For customer</th><th /></tr></thead>
        <tbody>{waiting.map((d) => <tr key={d.id}>
          <td>{d.device.name}<small className="nms-sub">{d.port ?? "—"}{d.findState !== null ? ` · state ${d.findState}` : ""}</small></td>
          <td><code>{d.serial}</code><small className="nms-sub">{d.maker ?? ""}</small></td>
          <td>{d.model ?? "—"}<small className="nms-sub">{d.firmware ?? ""}</small></td>
          <td>{d.loid ?? "—"}</td>
          <td>{when(d.lastSeenAt)}<small className="nms-sub">first {new Date(d.firstSeenAt).toLocaleString()}</small></td>
          <td><PortCustomerPicker portId={d.id} customer={d.intendedCustomer} canOperate={canOperate} onChanged={load} patchUrl={`/api/nms/discovery/${d.id}`} /></td>
          <td>{canOperate && <>
            <button type="button" className="text-action" onClick={() => setRegister(d)}><KeyRound size={12} /> Register…</button>
            <button type="button" className="text-action" disabled={busy === d.id} onClick={() => dismiss(d)}><CopyX size={12} /> Dismiss</button></>}</td>
        </tr>)}</tbody>
      </table></div>}
    {waiting.length > 0 && <p className="nms-hint">Register… asks for the change with the exact commands to approve (preview stage: nothing is sent yet, so register them on the OLT as usual for now). Once registered they move below until they are linked to a customer.</p>}
    {register && <OnuActionDialog deviceId={register.deviceId} kind="ONU_AUTHORIZE" discoveryId={register.id} serial={register.serial} defaultName={register.intendedCustomer?.accountRef ?? null} onClose={() => setRegister(null)} />}

    <h3 className="nms-disc-title">New on the network, no customer <span className="nms-sub">{fresh.length}</span></h3>
    {!fresh.length ? <p className="nms-hint">Every new ONT is linked to a customer. ONTs that appear on an OLT after discovery started, with no customer found by serial or name, show here.</p>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr><th>OLT · port · ONT</th><th>Serial</th><th>Model</th><th>Status</th><th>Since</th><th>Customer</th><th /></tr></thead>
        <tbody>{fresh.map((d) => <tr key={d.id}>
          <td>{d.device.name}<small className="nms-sub">{d.port ?? "—"} · ONT {d.ont?.ontId ?? "—"}{d.ont?.description ? ` · ${d.ont.description}` : ""}</small></td>
          <td><code>{d.serial}</code><small className="nms-sub">{d.maker ?? ""}</small></td>
          <td>{d.model ?? "—"}</td>
          <td>{d.ont?.status.toLowerCase() ?? "—"}{d.ont?.rxDbm !== null && d.ont?.rxDbm !== undefined && <small className="nms-sub">{d.ont.rxDbm.toFixed(1)} dBm</small>}</td>
          <td>{new Date(d.firstSeenAt).toLocaleString()}</td>
          <td>{d.ont && <PortCustomerPicker portId={d.ont.id} customer={d.ont.customer ?? d.intendedCustomer} canOperate={canOperate} onChanged={load} patchUrl={`/api/nms/onts/${d.ont.id}`} />}</td>
          <td>{canOperate && <button type="button" className="text-action" disabled={busy === d.id} onClick={() => dismiss(d)}><CopyX size={12} /> Dismiss</button>}</td>
        </tr>)}</tbody>
      </table></div>}

    {data.duplicates.length > 0 && <>
      <h3 className="nms-disc-title tone-warn-ink">Same serial in more than one place <span className="nms-sub">{data.duplicates.length}</span></h3>
      <p className="nms-hint">One ONU cannot be in two places: a moved ONU whose old record has not cleared yet, a typing mistake on the OLT, or a cloned serial.</p>
      <ul className="nms-disc-list">{data.duplicates.map((g) => <li key={g.serial}><code>{g.serial}</code>{g.onts.map((o) => <span key={o.id} className="nms-sub">{o.device} · {o.port ?? "—"} · ONT {o.ontId} · {o.status.toLowerCase()}{o.customer ? ` · ${o.customer.accountRef}` : ""}</span>)}</li>)}</ul>
    </>}

    {done.length > 0 && <>
      <button type="button" className="text-action nms-disc-toggle" onClick={() => setShowDone((v) => !v)}>{showDone ? "Hide" : "Show"} dealt with recently ({done.length})</button>
      {showDone && <ul className="nms-disc-list">{done.map((d) => <li key={d.id}>
        <code>{d.serial}</code>
        <span className="nms-sub">{d.device.name} · {d.port ?? "—"} · {d.reviewedAt ? `dismissed${d.reviewNote ? `: ${d.reviewNote}` : ""}` : d.ont?.customer ? `linked to ${d.ont.customer.accountRef}` : d.stage === "GONE" ? "left the waiting list without being registered" : d.ont?.status === "REMOVED" ? "removed from the OLT" : d.stage.toLowerCase()}</span>
        {canOperate && d.reviewedAt && <button type="button" className="text-action" disabled={busy === d.id} onClick={() => void act(d.id, { action: "restore", id: d.id })}><RotateCcw size={12} /> Restore</button>}
      </li>)}</ul>}
    </>}

    <h3 className="nms-disc-title"><History size={13} aria-hidden /> ONT history</h3>
    {!data.history.length ? <p className="nms-hint">Registrations, replacements (a new serial in the same place), moves and removals appear here as the OLTs report them. Kept a year.</p>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr><th>When</th><th>What</th><th>OLT · port · ONT</th><th>Serial</th><th>Customer</th></tr></thead>
        <tbody>{data.history.map((e) => <tr key={e.id}>
          <td>{new Date(e.at).toLocaleString()}</td>
          <td>{KIND[e.kind] ?? e.kind}{e.detail && <small className="nms-sub">{e.detail}</small>}</td>
          <td>{e.device}<small className="nms-sub">{e.port ?? "—"} · ONT {e.ontId}</small></td>
          <td><code>{e.serial ?? "—"}</code></td>
          <td>{e.customer ? `${e.customer.accountRef}` : "—"}</td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}

function Heading({ onClose, attention }: { onClose: () => void; attention?: number }) {
  return <div className="ops-panel-heading">
    <div><span className="eyebrow"><Radar size={11} aria-hidden /> OLTs · ONUs</span><h2>ONU discovery{attention ? <span className="nms-disc-badge">{attention} need attention</span> : null}</h2></div>
    <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
  </div>;
}
