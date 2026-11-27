"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, ChevronRight, CircleHelp, GitMerge, LoaderCircle, MapPin, RefreshCw, Trash2, Undo2 } from "lucide-react";

/** Splicing by joint: pick a closure/dome/FDT/FAT, see the cables ending there, splice core ranges in one go. */

type JointCable = {
  cableId: string; code: string; name: string; strandCount: number; end: string;
  otherEnd: { id: string; code: string; type: string } | null; fromPopSide: boolean;
  free: number; proposed: number; commissioned: number; customer: number; splitter: number;
};
type Joint = { id: string; code: string; name: string; type: string; point: { lat: number; lng: number } | null; hops: number | null; cables: JointCable[] };
type CableRow = { id: string; code: string; name: string; strandCount: number; a: string | null; b: string | null };
type Core = { endpointId: string; cableId: string; number: number; state: "free" | "proposed" | "commissioned" | "customer" | "splitter"; partner: string | null };
type Group = { status: string; cableA: { id: string; code: string }; cableB: { id: string; code: string }; ranges: string[]; count: number; ids: string[] };

const COLORS = ["#0066cc", "#ff8800", "#00a651", "#8b4513", "#708090", "#f3f5f7", "#d32f2f", "#1f1f1f", "#fbc02d", "#8e44ad", "#e75480", "#00bcd4"];
const NAMES = ["Blue", "Orange", "Green", "Brown", "Slate", "White", "Red", "Black", "Yellow", "Violet", "Rose", "Aqua"];
const color = (n: number) => COLORS[(n - 1) % 12];
const colorName = (n: number) => `${NAMES[(n - 1) % 12]}${n > 12 ? ` (tube ${Math.ceil(n / 12)})` : ""}`;
const pad = (n: number) => String(n).padStart(2, "0");
const TYPE_LABEL: Record<string, string> = { CLOSURE: "Dome", FDT: "FDT", FAT: "FAT", POP: "PoP", ODF: "ODF", TERMINAL: "Box" };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { credentials: "include", headers: init?.body ? { "Content-Type": "application/json" } : undefined, ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || "Request failed.");
  return body as T;
}

export function SplicePlanner({ canEdit, canManage, onChanged }: { canEdit: boolean; canManage: boolean; onChanged?: () => void }) {
  const [data, setData] = useState<{ joints: Joint[]; cables: CableRow[] } | null>(null);
  const [jointId, setJointId] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(() => api<{ joints: Joint[]; cables: CableRow[] }>("/api/splicing").then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  const joint = data?.joints.find((j) => j.id === jointId) ?? null;
  const q = query.trim().toLowerCase();
  const joints = (data?.joints ?? []).filter((j) => !q || j.code.toLowerCase().includes(q) || j.name.toLowerCase().includes(q));

  return <section className="panel splice-planner">
    <div className="panel-heading"><div className="mini-icon blue"><GitMerge size={17} /></div>
      <div><h2>Splice by joint</h2><p>Every closure, dome, FDT, FAT and PoP where cables end, ordered outward from the PoP. Pick one, then splice cores in ranges.</p></div>
      <button type="button" className="soft-button" onClick={() => void load()}><RefreshCw size={14} /> Refresh</button></div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {!data ? <div className="splice-empty"><LoaderCircle size={16} className="spin" /> Loading joints…</div> : <div className="splice-planner-grid">
      <div className="splice-joint-list">
        <input className="text-input" placeholder="Find a joint" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a joint" />
        {!joints.length && <p className="subtle-note">{data.joints.length ? "Nothing matches." : "No cable ends at any box yet. Draw cables snapped onto boxes on the map."}</p>}
        <ul>{joints.map((j) => {
          const free = j.cables.reduce((n, c) => n + c.free, 0);
          const spliced = j.cables.reduce((n, c) => n + c.commissioned, 0);
          const proposed = j.cables.reduce((n, c) => n + c.proposed, 0);
          return <li key={j.id}><button type="button" className={`splice-joint ${j.id === jointId ? "active" : ""}`} onClick={() => setJointId(j.id)}>
            <span className="splice-joint-type">{TYPE_LABEL[j.type] ?? j.type}</span>
            <span className="splice-joint-main"><strong>{j.code}</strong><small>{j.cables.length} cable{j.cables.length === 1 ? "" : "s"} · {free} free{proposed ? ` · ${proposed / 2} proposed` : ""}{spliced ? ` · ${spliced / 2} spliced` : ""}</small></span>
            <span className="splice-joint-hops" title="Joints from the PoP">{j.hops === null ? "—" : j.hops === 0 ? "PoP" : `+${j.hops}`}</span>
            <ChevronRight size={13} aria-hidden />
          </button></li>;
        })}</ul>
      </div>
      {joint ? <JointView key={joint.id} joint={joint} allCables={data.cables} canEdit={canEdit} canManage={canManage} onChanged={() => { void load(); onChanged?.(); }} />
        : <div className="splice-empty"><CircleHelp size={16} /> Choose a joint on the left to see its cables and splice them.</div>}
    </div>}
  </section>;
}

function JointView({ joint, allCables, canEdit, canManage, onChanged }: { joint: Joint; allCables: CableRow[]; canEdit: boolean; canManage: boolean; onChanged: () => void }) {
  const [detail, setDetail] = useState<{ cores: Core[]; groups: Group[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const here = joint.cables;
  const popSide = here.find((c) => c.fromPopSide) ?? here[0];
  const [cableA, setCableA] = useState(popSide?.cableId ?? "");
  const [cableB, setCableB] = useState(here.find((c) => c.cableId !== popSide?.cableId)?.cableId ?? "");
  const [startA, setStartA] = useState(1);
  const [startB, setStartB] = useState(1);
  const [count, setCount] = useState(1);
  const [showOthers, setShowOthers] = useState(false);

  const loadDetail = useCallback(() => api<{ cores: Core[]; groups: Group[] }>(`/api/splicing?jointId=${joint.id}`).then(setDetail).catch((e) => setError(e.message)), [joint.id]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);

  const coresOf = useCallback((cableId: string) => (detail?.cores ?? []).filter((c) => c.cableId === cableId), [detail]);
  const firstFree = (cableId: string) => coresOf(cableId).find((c) => c.state === "free")?.number ?? 1;
  const a = here.find((c) => c.cableId === cableA), b = here.find((c) => c.cableId === cableB);
  // Defaults when a cable changes: start at its first free core, splice as many as both have free.
  useEffect(() => {
    if (!detail || !a || !b) return;
    const fa = firstFree(a.cableId), fb = firstFree(b.cableId);
    setStartA(fa); setStartB(fb);
    setCount(Math.max(1, Math.min(a.strandCount - fa + 1, b.strandCount - fb + 1, a.free, b.free)));
  }, [cableA, cableB, detail]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = useMemo(() => {
    if (!a || !b) return [];
    const ca = new Map(coresOf(a.cableId).map((c) => [c.number, c])), cb = new Map(coresOf(b.cableId).map((c) => [c.number, c]));
    return Array.from({ length: Math.max(0, Math.min(count, 432)) }, (_, i) => {
      const x = ca.get(startA + i), y = cb.get(startB + i);
      const problem = !x ? `${a.code} has no F${pad(startA + i)}` : !y ? `${b.code} has no F${pad(startB + i)}`
        : x.state !== "free" ? `${a.code} F${pad(x.number)} is ${x.state}${x.partner ? ` (to ${x.partner})` : ""}`
        : y.state !== "free" ? `${b.code} F${pad(y.number)} is ${y.state}${y.partner ? ` (to ${y.partner})` : ""}` : null;
      return { na: startA + i, nb: startB + i, problem };
    });
  }, [a, b, startA, startB, count, coresOf]);
  const problems = preview.filter((p) => p.problem);

  const propose = async () => {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await api<{ created: number; label: string }>("/api/splicing", { method: "POST", body: JSON.stringify({ action: "propose", jointId: joint.id, cableAId: cableA, startA, cableBId: cableB, startB, count }) });
      setNotice(`${r.created} splice${r.created === 1 ? "" : "s"} proposed: ${r.label}.${canManage ? " Commission them below once confirmed in the field." : " An administrator commissions them once confirmed in the field."}`);
      await loadDetail(); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save."); } finally { setBusy(false); }
  };
  const review = async (g: Group, action: "commission" | "discard") => {
    if (action === "discard" && !window.confirm(`Discard ${g.count} proposed splice${g.count === 1 ? "" : "s"} ${g.cableA.code} ↔ ${g.cableB.code}?`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await api<{ count: number }>("/api/splicing", { method: "POST", body: JSON.stringify({ action, ids: g.ids }) });
      setNotice(`${r.count} splice${r.count === 1 ? "" : "s"} ${action === "commission" ? "commissioned" : "discarded"}.`);
      await loadDetail(); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save."); } finally { setBusy(false); }
  };
  const others = allCables.filter((c) => !here.some((h) => h.cableId === c.id));

  return <div className="splice-joint-view">
    <div className="splice-joint-head">
      <div><span className="eyebrow">{TYPE_LABEL[joint.type] ?? joint.type}{joint.hops !== null ? ` · ${joint.hops === 0 ? "at the PoP" : `${joint.hops} joint${joint.hops === 1 ? "" : "s"} from the PoP`}` : " · not connected to the PoP in the records"}</span>
        <h3>{joint.code} <small>{joint.name !== joint.code ? joint.name : ""}</small></h3></div>
      {joint.point && <a className="text-action" href={`https://www.google.com/maps/dir/?api=1&destination=${joint.point.lat},${joint.point.lng}`} target="_blank" rel="noreferrer"><MapPin size={12} /> {joint.point.lat.toFixed(6)}, {joint.point.lng.toFixed(6)}</a>}
    </div>

    <div className="table-wrap"><table className="data-table splice-cables">
      <thead><tr><th>Cable ending here</th><th>Cores</th><th>Other end</th><th>Free</th><th>Proposed</th><th>Spliced</th><th>Drops / splitters</th></tr></thead>
      <tbody>{here.map((c) => <tr key={c.cableId}>
        <td><strong>{c.code}</strong>{c.fromPopSide && <span className="state-pill state-blue splice-pop-pill">from PoP</span>}<small className="table-secondary">{c.name}</small></td>
        <td>{c.strandCount}</td>
        <td>{c.otherEnd ? <><ArrowRight size={11} aria-hidden /> {TYPE_LABEL[c.otherEnd.type] ?? c.otherEnd.type} {c.otherEnd.code}</> : <span className="table-secondary">not at a box</span>}</td>
        <td>{c.free}</td><td>{c.proposed}</td><td>{c.commissioned}</td><td>{c.customer + c.splitter || "—"}</td>
      </tr>)}</tbody>
    </table></div>
    <button type="button" className="text-action" onClick={() => setShowOthers(!showOthers)}>{showOthers ? "Hide" : "Show"} the other {others.length} cables on the map</button>
    {showOthers && <ul className="splice-other-cables">{others.map((c) => <li key={c.id}><strong>{c.code}</strong> <span className="table-secondary">{c.strandCount} cores · {c.a ?? "?"} → {c.b ?? "?"}</span></li>)}
      <li className="subtle-note">These cables do not end at {joint.code}, so their cores cannot be spliced here. If one really passes through this joint, redraw it on the map so it ends here (or split it into two spans at this joint).</li></ul>}

    {canEdit && here.length >= 2 && <div className="splice-range-form">
      <h4>Splice a range of cores</h4>
      <div className="splice-range-row">
        <label><span className="field-label">From cable</span><select className="select-input" value={cableA} onChange={(e) => setCableA(e.target.value)}>{here.map((c) => <option key={c.cableId} value={c.cableId} disabled={c.cableId === cableB}>{c.code}{c.fromPopSide ? " (from PoP)" : ""}</option>)}</select></label>
        <label><span className="field-label">First core</span><input className="text-input" type="number" min={1} max={a?.strandCount ?? 1} value={startA} onChange={(e) => setStartA(Math.max(1, Number(e.target.value) || 1))} /></label>
        <ArrowRight size={16} aria-hidden className="splice-range-arrow" />
        <label><span className="field-label">To cable</span><select className="select-input" value={cableB} onChange={(e) => setCableB(e.target.value)}>{here.map((c) => <option key={c.cableId} value={c.cableId} disabled={c.cableId === cableA}>{c.code}{c.otherEnd ? ` → ${c.otherEnd.code}` : ""}</option>)}</select></label>
        <label><span className="field-label">First core</span><input className="text-input" type="number" min={1} max={b?.strandCount ?? 1} value={startB} onChange={(e) => setStartB(Math.max(1, Number(e.target.value) || 1))} /></label>
        <label><span className="field-label">How many</span><input className="text-input" type="number" min={1} max={432} value={count} onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))} /></label>
      </div>
      <div className="splice-range-shortcuts">
        <button type="button" className="text-action" onClick={() => { setStartB(startA); }}>Straight through (same core numbers)</button>
        {a && b && <button type="button" className="text-action" onClick={() => setCount(Math.max(1, Math.min(a.strandCount - startA + 1, b.strandCount - startB + 1)))}>All remaining cores</button>}
      </div>
      <div className="splice-preview" aria-label="Preview">
        {preview.slice(0, 96).map((p) => <div key={p.na} className={`splice-preview-row ${p.problem ? "bad" : ""}`} title={p.problem ?? `${colorName(p.na)} → ${colorName(p.nb)}`}>
          <i style={{ background: color(p.na) }} /><span>F{pad(p.na)}</span><ArrowRight size={10} aria-hidden /><i style={{ background: color(p.nb) }} /><span>F{pad(p.nb)}</span>
        </div>)}
        {preview.length > 96 && <span className="subtle-note">and {preview.length - 96} more</span>}
      </div>
      {problems.length > 0 && <p className="form-error" role="alert">{problems.length} core{problems.length === 1 ? "" : "s"} can&apos;t be spliced: {problems.slice(0, 3).map((p) => p.problem).join("; ")}{problems.length > 3 ? "…" : ""}</p>}
      <button type="button" className="primary-button" disabled={busy || !a || !b || problems.length > 0 || !preview.length} onClick={() => void propose()}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <GitMerge size={14} />} Propose {preview.length} splice{preview.length === 1 ? "" : "s"}
      </button>
      <p className="subtle-note">Proposals are records only, nothing is sent to any device. Traces and alarm impact follow splices once an administrator commissions them.</p>
    </div>}
    {canEdit && here.length < 2 && <p className="subtle-note">Only one cable ends at {joint.code}, so there is nothing to splice here yet{here[0]?.customer || here[0]?.splitter ? "" : " (customer drops and splitters are recorded in Box records)"}.</p>}

    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice && <div className="incident-notice" role="status">{notice}</div>}

    <h4>Splices at {joint.code}</h4>
    {!detail ? <p className="subtle-note">Loading…</p> : !detail.groups.length ? <p className="subtle-note">None recorded yet.</p> :
      <ul className="splice-groups">{detail.groups.map((g) => <li key={`${g.status}-${g.cableA.id}-${g.cableB.id}`}>
        <span className={`state-pill ${g.status === "COMMISSIONED" ? "state-green" : "state-amber"}`}>{g.status === "COMMISSIONED" ? "Spliced" : "Proposed"}</span>
        <span className="splice-group-main"><strong>{g.cableA.code} ↔ {g.cableB.code}</strong><small>{g.count} core{g.count === 1 ? "" : "s"}: {g.ranges.join(", ")}</small></span>
        {g.status === "PROPOSED" && <span className="splice-group-actions">
          {canManage && <button type="button" className="soft-button" disabled={busy} onClick={() => void review(g, "commission")}><Check size={13} /> Commission</button>}
          {canEdit && <button type="button" className="text-action" disabled={busy} onClick={() => void review(g, "discard")}><Trash2 size={12} /> Discard</button>}
        </span>}
        {g.status === "COMMISSIONED" && <span className="splice-group-actions table-secondary" title="Retire individual splices in the list below"><Undo2 size={12} /> retire below</span>}
      </li>)}</ul>}
  </div>;
}
