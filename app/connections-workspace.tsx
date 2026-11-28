"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDownUp, Check, CircleHelp, GitBranch, LoaderCircle, Plus, Radio, RefreshCw, ScanSearch } from "lucide-react";
import { statusTone } from "@/app/status";
import { SplicePlanner } from "@/app/splice-planner";
import { NetworkAssistant } from "@/app/network-assistant";
import type { NetworkAsset } from "@/app/map-canvas";

type TerminationType = "DOME" | "FAT" | "ODF" | "FDT" | "OLT" | "CUSTOMER_DEVICE";

const TERMINATION_OPTIONS: { value: TerminationType; label: string }[] = [
  { value: "DOME", label: "Dome closure" },
  { value: "FAT", label: "FAT" },
  { value: "ODF", label: "ODF" },
  { value: "FDT", label: "FDT" },
  { value: "OLT", label: "OLT" },
  { value: "CUSTOMER_DEVICE", label: "Customer end device" },
];

const FIBER_COLOR_CODES = [
  { name: "Blue", hex: "#0066cc" },
  { name: "Orange", hex: "#ff8800" },
  { name: "Green", hex: "#00a651" },
  { name: "Brown", hex: "#8b4513" },
  { name: "Slate", hex: "#708090" },
  { name: "White", hex: "#f3f5f7" },
  { name: "Red", hex: "#d32f2f" },
  { name: "Black", hex: "#1f1f1f" },
  { name: "Yellow", hex: "#fbc02d" },
  { name: "Violet", hex: "#8e44ad" },
  { name: "Rose", hex: "#e75480" },
  { name: "Aqua", hex: "#00bcd4" },
];

function terminationLabel(value: string | null | undefined) {
  return TERMINATION_OPTIONS.find((option) => option.value === value)?.label ?? "Not recorded";
}

function terminationGlyph(value: string | null | undefined) {
  switch (value) {
    case "DOME": return "⬤";
    case "FAT": return "▣";
    case "ODF": return "▦";
    case "FDT": return "▤";
    case "OLT": return "⌁";
    case "CUSTOMER_DEVICE": return "◉";
    default: return "•";
  }
}

async function parseApiResponse(response: Response, defaultError: string) {
  if (!response.ok) {
    const text = await response.text();
    try {
      const data = JSON.parse(text);
      throw new Error(data.error ?? defaultError);
    } catch {
      throw new Error(text || `HTTP ${response.status}: ${defaultError}`);
    }
  }
  return response.json();
}

type Strand = {
  id: string;
  number: number;
  tubeNumber: number | null;
  cable: { id: string; code: string; name: string };
  endpoints: {
    id: string;
    end: string;
    customerId: string | null;
    terminationType: TerminationType | null;
    asset: { id: string; name: string; type: string } | null;
    connectionSlot: { connection: { id: string; status: string; endpointAId: string; endpointBId: string } } | null;
  }[];
};

type ConnectionEnd = {
  id: string;
  end: string;
  terminationType: TerminationType | null;
  strand: { number: number; cable: { code: string } };
};

type Connection = {
  id: string;
  status: string;
  endpointAId: string;
  endpointBId: string;
  assetId: string | null;
  createdAt: string;
  endpointA: ConnectionEnd;
  endpointB: ConnectionEnd;
};

const connectionEndLabel = (endpoint: ConnectionEnd) => `${endpoint.strand.cable.code} · F${String(endpoint.strand.number).padStart(2, "0")} · end ${endpoint.end}`;

type StrandEndpointView = Strand["endpoints"][number] & {
  strandNumber: number;
  tubeNumber: number | null;
  cable: Strand["cable"];
};

export function ConnectionsWorkspace({ boxes, canEdit, canManage, initialAssetId }: { boxes: NetworkAsset[]; canEdit: boolean; canManage: boolean; initialAssetId?: string | null }) {
  const initialBoxId = boxes.some((box) => box.id === initialAssetId) ? initialAssetId ?? "" : "";
  const [spliceBox, setSpliceBox] = useState(initialBoxId);
  const [strands, setStrands] = useState<Strand[]>([]);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [leftTermination, setLeftTermination] = useState("");
  const [rightTermination, setRightTermination] = useState("");
  const [trace, setTrace] = useState<{ status: string; cables: { code: string; name: string }[]; strands: { cable: string; number: number }[]; disconnectedEnds: { cable: string; strandNumber: number; end: string }[]; note: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Opened from a cable on the map: list that cable's ends until a box is chosen.
  const initialCableId = initialAssetId && !boxes.some((box) => box.id === initialAssetId) ? initialAssetId : "";
  // Strand ends listed for splicing: those recorded in the chosen box (or on the
  // cable this page was opened from) plus ends not yet placed in any box. The
  // whole organization is too large to send at once (docs/performance-baseline.md).
  const strandQuery = spliceBox
    ? `assetId=${encodeURIComponent(spliceBox)}&unlocated=1`
    : initialCableId ? `cableId=${encodeURIComponent(initialCableId)}&unlocated=1` : "unlocated=1";

  const load = useCallback(async () => {
    setError("");
    const [strandResponse, exportResponse] = await Promise.all([fetch(`/api/strands?${strandQuery}`), fetch("/api/connections/list")]);

    const strandData: Strand[] = await parseApiResponse(strandResponse, "Could not load strands.");
    setStrands(strandData);

    if (exportResponse.ok) {
      setConnections(await exportResponse.json());
    }

    const available = strandData.flatMap((strand) => strand.endpoints).filter((endpoint) => !endpoint.customerId);
    const preferred = (initialCableId ? strandData.find((strand) => strand.cable.id === initialCableId)?.endpoints.find((endpoint) => !endpoint.customerId) : undefined) ?? available[0];
    const listed = new Set(available.map((endpoint) => endpoint.id));
    setLeft((current) => (current && listed.has(current) ? current : preferred?.id ?? ""));
    setRight((current) => (current && listed.has(current) ? current : ""));
  }, [strandQuery, initialCableId]);

  useEffect(() => { load().catch((reason) => setError(reason.message)); }, [load]);

  const endpoints = useMemo(() => strands.flatMap((strand) => strand.endpoints.filter((endpoint) => !endpoint.customerId).map((endpoint) => ({
    ...endpoint,
    strandNumber: strand.number,
    tubeNumber: strand.tubeNumber,
    cable: strand.cable,
  }))), [strands]);

  const cableCount = useMemo(() => new Set(strands.map((strand) => strand.cable.id)).size, [strands]);
  const selectedLeft = useMemo(() => endpoints.find((endpoint) => endpoint.id === left), [endpoints, left]);
  const selectedRight = useMemo(() => endpoints.find((endpoint) => endpoint.id === right), [endpoints, right]);

  useEffect(() => { setLeftTermination(selectedLeft?.terminationType ?? ""); }, [selectedLeft?.id, selectedLeft?.terminationType]);
  useEffect(() => { setRightTermination(selectedRight?.terminationType ?? ""); }, [selectedRight?.id, selectedRight?.terminationType]);

  async function createProposal() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpointAId: left,
          endpointBId: right,
          assetId: spliceBox || null,
          terminationA: leftTermination || null,
          terminationB: rightTermination || null,
        }),
      });
      await parseApiResponse(response, "Could not create proposal.");
      await load();
      setRight("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create proposal.");
    } finally { setBusy(false); }
  }

  async function commission(id: string) {
    setError("");
    const response = await fetch(`/api/connections/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "COMMISSIONED" }),
    });
    await parseApiResponse(response, "Could not commission connection.");
    await load();
  }

  async function retire(id: string) {
    const confirmed = window.confirm("Retire this splice record? It will be excluded from commissioned traces.");
    if (!confirmed) return;
    setError("");
    const response = await fetch(`/api/connections/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "RETIRED" }),
    });
    await parseApiResponse(response, "Could not retire connection.");
    await load();
  }

  async function deleteProposal(id: string) {
    if (!window.confirm("Delete this proposed splice? Reviewed splice history cannot be deleted.")) return;
    setError("");
    const response = await fetch(`/api/connections/${id}`, { method: "DELETE" });
    await parseApiResponse(response, "Could not delete splice proposal.");
    await load();
  }

  async function updateLocation(id: string, assetId: string | null) {
    setError("");
    const response = await fetch(`/api/connections/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetId }),
    });
    await parseApiResponse(response, "Could not update splice location.");
    await load();
    return true;
  }

  async function runTrace() {
    setError("");
    const response = await fetch(`/api/connections/trace?endpointId=${encodeURIComponent(left)}`);
    const data = await parseApiResponse(response, "Could not trace.");
    setTrace(data);
  }

  const endpointLabel = (id: string) => {
    const endpoint = endpoints.find((item) => item.id === id);
    return endpoint ? `${endpoint.cable.code} · F${String(endpoint.strandNumber).padStart(2, "0")} · end ${endpoint.end}` : "Unknown endpoint";
  };

  const endpointOptionLabel = (endpoint: (typeof endpoints)[number]) => {
    const tube = endpoint.tubeNumber ? ` · Tube ${endpoint.tubeNumber}` : "";
    return `${endpoint.cable.code}${tube} · Core F${String(endpoint.strandNumber).padStart(2, "0")} · end ${endpoint.end}`;
  };

  return (
    <div className="connections-page">
      <div className="section-heading">
        <div><span className="eyebrow">FIBER INTELLIGENCE</span><h1>Connections & splicing</h1><p>Propose strand-to-strand joins and trace commissioned fiber only.</p></div>
        <button className="soft-button" onClick={() => load().catch((reason) => setError(reason.message))}><RefreshCw size={15} /> Refresh</button>
      </div>
      <div className="phase-banner"><CircleHelp size={18} /><div><strong>Recorded topology only</strong><span>Map crossings never create connections. Commissioned splices and splitters are followed by customer traces; confirm the physical route before commissioning. OLTs are not modeled; customer traces include an estimated optical budget from recorded topology, not measured power.</span></div></div>
      {(canEdit || canManage) && <NetworkAssistant onChanged={() => { load().catch((reason) => setError(reason.message)); }} />}
      <SplicePlanner canEdit={canEdit} canManage={canManage} onChanged={() => { load().catch((reason) => setError(reason.message)); }} />
      <div className="connections-grid">
        {canEdit && <section className="panel splice-panel">
          <div className="panel-heading"><div className="mini-icon blue"><GitBranch size={17} /></div><div><h2>Single splice (advanced)</h2><p>One strand end to another, including ends not yet placed in a box. Each endpoint can have one connection.</p></div></div>
          <label className="field-label" htmlFor="splice-box">Splice location (box)</label>
          <select id="splice-box" className="select-input" value={spliceBox} onChange={(event) => setSpliceBox(event.target.value)}>
            <option value="">Not recorded</option>
            {boxes.map((box) => <option key={box.id} value={box.id}>{box.type} · {box.name} ({box.code})</option>)}
          </select>
          <div className="subtle-note">{spliceBox
            ? "Listing strand ends recorded in this box, plus ends not yet placed in any box."
            : initialCableId
              ? "Listing this cable's strand ends, plus ends not yet placed in any box. Choose a box to list the ends recorded there."
              : "Listing strand ends not yet placed in any box. Choose a box to list the ends recorded there."}</div>
          <label className="field-label" htmlFor="endpoint-a">First strand end</label>
          <select id="endpoint-a" className="select-input" value={left} onChange={(event) => setLeft(event.target.value)}>
            {endpoints.map((endpoint) => <option key={endpoint.id} value={endpoint.id}>{endpointOptionLabel(endpoint)}</option>)}
          </select>
          {selectedLeft && <EndpointDetailCard endpoint={selectedLeft} termination={leftTermination} onTermination={setLeftTermination} selectId="termination-a" />}
          <div className="splice-symbol"><span /><ArrowDownUp size={16} /><span /></div>
          <label className="field-label" htmlFor="endpoint-b">Second strand end</label>
          <select id="endpoint-b" className="select-input" value={right} onChange={(event) => setRight(event.target.value)}>
            <option value="">Choose a different strand end</option>
            {endpoints.filter((endpoint) => endpoint.id !== left).map((endpoint) => <option key={endpoint.id} value={endpoint.id}>{endpointOptionLabel(endpoint)}</option>)}
          </select>
          {selectedRight && <EndpointDetailCard endpoint={selectedRight} termination={rightTermination} onTermination={setRightTermination} selectId="termination-b" />}
          <SpliceSketchEditor
            endpoints={endpoints}
            left={left}
            right={right}
            onChoose={(endpointAId, endpointBId) => { setLeft(endpointAId); setRight(endpointBId); }}
          />
          <button className="primary-button full-button" disabled={!left || !right || busy} onClick={createProposal}>{busy ? <LoaderCircle size={16} className="spin" /> : <Plus size={16} />} Save as proposal</button>
          <div className="subtle-note">Proposals do not affect commissioned traces until reviewed. The equipment choices are saved on each strand end with the proposal.</div>
        </section>}
        <section className="panel strand-panel">
          <div className="panel-heading"><div className="mini-icon green"><Radio size={17} /></div><div><h2>Documented strands</h2><p>{strands.length} {strands.length === 1 ? "fiber" : "fibers"} across {cableCount} {cableCount === 1 ? "cable" : "cables"} {spliceBox ? "in this box or unplaced" : initialCableId ? "on this cable or unplaced" : "not yet placed in a box"}</p></div></div>
          <FiberColorLegend />
          <div className="strand-list">
            {strands.slice(0, 9).map((strand) => <div className="strand-row" key={strand.id}>
              <span className="fiber-dot" style={{ background: fiberColor(strand.number) }} title={fiberColorName(strand.number)} />
              <span className="strand-name"><strong>{strand.cable.code}</strong><small>{strand.cable.name}</small></span>
              <span className="strand-number">F{String(strand.number).padStart(2, "0")}</span>
              <span className={`state-pill ${statusTone(strand.endpoints.some((endpoint) => endpoint.connectionSlot?.connection.status === "COMMISSIONED") ? "CONNECTED" : "OPEN")}`}>{strand.endpoints.some((endpoint) => endpoint.connectionSlot?.connection.status === "COMMISSIONED") ? "Connected" : "Open"}</span>
            </div>)}
          </div>
          <button className="outline-button full-button" onClick={runTrace} disabled={!left}><ScanSearch size={15} /> Trace selected endpoint</button>
        </section>
      </div>
      {trace && <section className="panel trace-panel">
        <div className="trace-title"><div><span className={`state-pill ${statusTone(trace.status)}`}>{trace.status}</span><h2>Connectivity trace</h2></div><p>From {endpointLabel(left)}</p></div>
        <div className="trace-sequence">{trace.strands.map((strand, index) => <span key={`${strand.cable}-${strand.number}`} className="trace-chip">{index > 0 && <span className="trace-arrow">→</span>}{strand.cable} / F{String(strand.number).padStart(2, "0")}</span>)}</div>
        {trace.disconnectedEnds.length > 0 && <div className="incomplete-note">Trace is incomplete. Open ends: {trace.disconnectedEnds.map((end) => `${end.cable} F${end.strandNumber} ${end.end}`).join(", ")}</div>}
        <p className="subtle-note">{trace.note}</p>
      </section>}
      <section className="panel proposals-panel">
        <div className="panel-heading"><div className="mini-icon amber"><Check size={17} /></div><div><h2>Connection review</h2><p>Proposals remain separate from the commissioned graph.</p></div></div>
        {connections.length === 0 ? <div className="empty-state">No splice proposals or commissioned connections yet.</div> :
          <div className="table-wrap"><table><thead><tr><th>Endpoint A</th><th>Endpoint B</th><th>Equipment</th><th>Status</th><th>Created</th><th>Splice location</th><th /></tr></thead><tbody>{connections.map((connection) => <tr key={connection.id}>
            <td>{connectionEndLabel(connection.endpointA)}</td><td>{connectionEndLabel(connection.endpointB)}</td>
            <td>
              <div className="equipment-pair">
                <span className="equipment-chip">{terminationGlyph(connection.endpointA.terminationType)} {terminationLabel(connection.endpointA.terminationType)}</span>
                <span className="equipment-arrow">↔</span>
                <span className="equipment-chip">{terminationGlyph(connection.endpointB.terminationType)} {terminationLabel(connection.endpointB.terminationType)}</span>
              </div>
            </td>
            <td><span className={`state-pill ${statusTone(connection.status)}`}>{connection.status}</span></td>
            <td>{new Date(connection.createdAt).toLocaleDateString()}</td>
            <td>{canManage && connection.status === "PROPOSED"
              ? <SpliceLocationEditor connection={connection} boxes={boxes} onSave={(assetId) => updateLocation(connection.id, assetId)} />
              : boxes.find((box) => box.id === connection.assetId)?.name ?? "Not recorded"}</td>
            <td>{canManage && connection.status === "PROPOSED" && <>
                <button className="text-action" onClick={() => commission(connection.id)}>Review & commission</button>
                <button className="text-action danger-action" onClick={() => deleteProposal(connection.id)}>Delete</button>
              </>}
              {canManage && connection.status === "COMMISSIONED" && <button className="text-action danger-action" onClick={() => retire(connection.id)}>Retire</button>}</td>
          </tr>)}</tbody></table></div>}
      </section>
      {error && <div className="toast-error" role="alert">{error}</div>}
    </div>
  );
}

function EndpointDetailCard({ endpoint, termination, onTermination, selectId }: {
  endpoint: {
    end: string;
    strandNumber: number;
    tubeNumber: number | null;
    terminationType: TerminationType | null;
    asset: { id: string; name: string; type: string } | null;
    cable: { id: string; code: string; name: string };
  };
  termination: string;
  onTermination: (value: string) => void;
  selectId: string;
}) {
  return <div className="endpoint-detail-card">
    <div className="endpoint-detail-grid">
      <span><small>Cable</small><strong>{endpoint.cable.code}</strong></span>
      <span><small>Buffer tube</small><strong>{endpoint.tubeNumber ? `Tube ${endpoint.tubeNumber}` : "—"}</strong></span>
      <span><small>Core</small><strong>F{String(endpoint.strandNumber).padStart(2, "0")}</strong></span>
      <span><small>End</small><strong>{endpoint.end}</strong></span>
    </div>
    <div className="subtle-note">Located at: {endpoint.asset ? `${endpoint.asset.type} · ${endpoint.asset.name}` : "Not recorded"}</div>
    <label className="field-label" htmlFor={selectId}>Connects to equipment</label>
    <select id={selectId} className="select-input" value={termination} onChange={(event) => onTermination(event.target.value)}>
      <option value="">Not recorded</option>
      {TERMINATION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </div>;
}

function SpliceSketchEditor({ endpoints, left, right, onChoose }: {
  endpoints: StrandEndpointView[];
  left: string;
  right: string;
  onChoose: (endpointAId: string, endpointBId: string) => void;
}) {
  const cableOptions = useMemo(
    () => Array.from(new Map(endpoints.map((endpoint) => [endpoint.cable.id, endpoint.cable])).values())
      .sort((a, b) => a.code.localeCompare(b.code)),
    [endpoints],
  );
  const [leftCableId, setLeftCableId] = useState("");
  const [rightCableId, setRightCableId] = useState("");
  const [dragFrom, setDragFrom] = useState("");
  const [dragTo, setDragTo] = useState("");

  useEffect(() => {
    if (!cableOptions.length) return;
    const leftChoice = endpoints.find((endpoint) => endpoint.id === left)?.cable.id ?? cableOptions[0].id;
    const rightChoice = endpoints.find((endpoint) => endpoint.id === right)?.cable.id
      ?? cableOptions.find((option) => option.id !== leftChoice)?.id
      ?? cableOptions[0].id;
    setLeftCableId((current) => current || leftChoice);
    setRightCableId((current) => current || rightChoice);
  }, [cableOptions, endpoints, left, right]);

  const leftRows = useMemo(
    () => endpoints.filter((endpoint) => endpoint.cable.id === leftCableId && endpoint.id !== right)
      .sort((a, b) => a.strandNumber - b.strandNumber || a.end.localeCompare(b.end)),
    [endpoints, leftCableId, right],
  );
  const rightRows = useMemo(
    () => endpoints.filter((endpoint) => endpoint.cable.id === rightCableId && endpoint.id !== left)
      .sort((a, b) => a.strandNumber - b.strandNumber || a.end.localeCompare(b.end)),
    [endpoints, rightCableId, left],
  );

  if (!endpoints.length) {
    return <div className="splice-sketch-panel">
      <div className="splice-sketch-header">
        <strong>Visual splice planner</strong>
        <small>No strand endpoints available. Create cables with strands first.</small>
      </div>
    </div>;
  }

  const selectedLeft = leftRows.find((row) => row.id === left) ?? null;
  const selectedRight = rightRows.find((row) => row.id === right) ?? null;
  const leftIndex = selectedLeft ? leftRows.findIndex((row) => row.id === selectedLeft.id) : -1;
  const rightIndex = selectedRight ? rightRows.findIndex((row) => row.id === selectedRight.id) : -1;
  const dragLeft = leftRows.find((row) => row.id === dragFrom) ?? null;
  const dragRight = rightRows.find((row) => row.id === dragTo) ?? null;
  const dragLeftIndex = dragLeft ? leftRows.findIndex((row) => row.id === dragLeft.id) : -1;
  const dragRightIndex = dragRight ? rightRows.findIndex((row) => row.id === dragRight.id) : -1;

  return <div className="splice-sketch-panel" onPointerUp={() => {
    if (dragFrom && dragTo) onChoose(dragFrom, dragTo);
    setDragFrom("");
    setDragTo("");
  }}>
    <div className="splice-sketch-header">
      <strong>Visual splice planner</strong>
      <small>Drag a core from cable A to cable B to select both ends quickly.</small>
    </div>
    <div className="splice-sketch-filters">
      <label className="field-label" htmlFor="left-cable-select">Cable A</label>
      <select id="left-cable-select" className="select-input compact" value={leftCableId} onChange={(event) => setLeftCableId(event.target.value)}>
        {cableOptions.map((cable) => <option key={cable.id} value={cable.id}>{cable.code}</option>)}
      </select>
      <label className="field-label" htmlFor="right-cable-select">Cable B</label>
      <select id="right-cable-select" className="select-input compact" value={rightCableId} onChange={(event) => setRightCableId(event.target.value)}>
        {cableOptions.map((cable) => <option key={cable.id} value={cable.id}>{cable.code}</option>)}
      </select>
    </div>
    <div className="splice-sketch-board">
      <svg className="splice-link-layer" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        {leftIndex >= 0 && rightIndex >= 0 && (
          <path
            d={`M 16 ${10 + leftIndex * 9} C 35 ${10 + leftIndex * 9}, 65 ${10 + rightIndex * 9}, 84 ${10 + rightIndex * 9}`}
            className="splice-link selected"
          />
        )}
        {dragLeftIndex >= 0 && dragRightIndex >= 0 && (
          <path
            d={`M 16 ${10 + dragLeftIndex * 9} C 35 ${10 + dragLeftIndex * 9}, 65 ${10 + dragRightIndex * 9}, 84 ${10 + dragRightIndex * 9}`}
            className="splice-link dragging"
          />
        )}
      </svg>
      <div className="splice-side">
        {leftRows.slice(0, 10).map((endpoint) => <button
          key={endpoint.id}
          type="button"
          className={`splice-core-row ${endpoint.id === left ? "active" : ""}`}
          onPointerDown={() => { setDragFrom(endpoint.id); setDragTo(""); }}
          onClick={() => onChoose(endpoint.id, right)}
        >
          <span className="fiber-dot" style={{ background: fiberColor(endpoint.strandNumber) }} title={fiberColorName(endpoint.strandNumber)} />
          <span className="splice-core-label">F{String(endpoint.strandNumber).padStart(2, "0")} · {endpoint.end}{endpoint.tubeNumber ? ` · T${endpoint.tubeNumber}` : ""}</span>
        </button>)}
      </div>
      <div className="splice-side right">
        {rightRows.slice(0, 10).map((endpoint) => <button
          key={endpoint.id}
          type="button"
          className={`splice-core-row ${endpoint.id === right ? "active" : ""}`}
          onPointerEnter={() => { if (dragFrom) setDragTo(endpoint.id); }}
          onClick={() => onChoose(left, endpoint.id)}
        >
          <span className="splice-core-label">F{String(endpoint.strandNumber).padStart(2, "0")} · {endpoint.end}{endpoint.tubeNumber ? ` · T${endpoint.tubeNumber}` : ""}</span>
          <span className="fiber-dot" style={{ background: fiberColor(endpoint.strandNumber) }} title={fiberColorName(endpoint.strandNumber)} />
        </button>)}
      </div>
    </div>
    <p className="subtle-note">Color and numbering follow the standard 12-color core cycle. More than 12 cores repeat the same sequence.</p>
  </div>;
}

function FiberColorLegend() {
  return <div className="fiber-color-legend">
    {FIBER_COLOR_CODES.map((color, index) => <span key={color.name} className="fiber-color-chip">
      <span className="fiber-dot" style={{ background: color.hex }} />
      <small>{index + 1} {color.name}</small>
    </span>)}
  </div>;
}

function SpliceLocationEditor({ connection, boxes, onSave }: { connection: Connection; boxes: NetworkAsset[]; onSave: (assetId: string | null) => Promise<boolean> }) {
  const [assetId, setAssetId] = useState(connection.assetId ?? "");
  const [saving, setSaving] = useState(false);
  const dirty = assetId !== (connection.assetId ?? "");
  return <div className="splice-location-editor">
    <select className="select-input compact" aria-label="Splice location" value={assetId} onChange={(event) => setAssetId(event.target.value)}>
      <option value="">Not recorded</option>
      {boxes.map((box) => <option key={box.id} value={box.id}>{box.type} · {box.name}</option>)}
    </select>
    {dirty && <button className="text-action" disabled={saving} onClick={async () => {
      setSaving(true);
      try {
        if (await onSave(assetId || null)) setSaving(false);
      } finally {
        setSaving(false);
      }
    }}>{saving ? "Saving…" : "Save"}</button>}
  </div>;
}

function fiberColor(number: number) {
  return FIBER_COLOR_CODES[(number - 1) % FIBER_COLOR_CODES.length].hex;
}

function fiberColorName(number: number) {
  return FIBER_COLOR_CODES[(number - 1) % FIBER_COLOR_CODES.length].name;
}
