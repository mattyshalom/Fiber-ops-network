"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, CheckCircle2, CircleHelp, FileUp, LoaderCircle, Map as MapIcon, RefreshCw, Route, Users, Zap } from "lucide-react";

/** Shapes returned by /api/p5/otdr/* (see lib/otdr/analyze-trace.ts). */
type Customer = { id: string; accountRef: string; name: string };
type Location =
  | { status: "LOCATED"; cableCode: string; strandNumber: number; offsetM: number; remainingM: number; point: [number, number] | null; notes: string[] }
  | { status: "BEYOND_RECORDS" | "UNKNOWN_LENGTH" | "NO_PATH"; detail: string };
type Fault = { eventIndex: number; reason: "MARKED_FAULT" | "HIGH_LOSS" | "PREMATURE_END"; detail: string; described: string; location: Location; affected: Customer[]; atRisk: Customer[] };
type TraceEvent = { index: number; type: string; rawType: string; distanceM: number; lossDb: number | null; reflectanceDb: number | null; described: string; location: Location };
type Analysis = {
  launch: { label: string; box: { name: string } | null };
  path: { documentedLengthM: number; stop: { reason: string; detail: string }; segments: Array<{ cableCode: string; strandNumber: number; startM: number; lengthM: number | null; lengthBasis: string; from: string | null; to: string | null; viaSplitter: string | null }> };
  events: TraceEvent[];
  faults: Fault[];
  /** Missing on traces analysed before attention limits existed. */
  attention?: Attention[];
  warnings: string[];
};
type Attention = { eventIndex: number; limitDb: number; detail: string; described: string; location: Location };
type TraceDetail = {
  id: string; fileName: string; wavelengthNm: number | null; createdAt: string; analysis: Analysis;
  uploadedBy: { displayName: string } | null;
  faults: Array<{ id: string; eventIndex: number; status: string }>;
};
type TraceSummary = { id: string; fileName: string; createdAt: string; faultCount: number; openFaults: number; affectedCustomers: number; launch: string | null; launchBox: string | null; uploadedBy: { displayName: string } | null };
type Box = { id: string; code: string; name: string; type: string };
type Termination = { id: string; end: string; strand: { number: number; cable: { code: string; name: string } } };

const REASON_LABEL: Record<Fault["reason"], string> = { MARKED_FAULT: "Marked fault", HIGH_LOSS: "High loss", PREMATURE_END: "Fiber ends early" };
const STATUS_PILL: Record<string, string> = { PENDING: "ops-critical", REVIEWED: "ops-high", RESOLVED: "ops-low" };
const STOP_LABEL: Record<string, string> = {
  END_OF_RECORDS: "Documented path ends", SPLITTER: "Stops at a splitter", UNKNOWN_LENGTH: "Cable length unknown",
  AMBIGUOUS_SPLICES: "Ambiguous splices", LOOP: "Records loop", MISSING_STRAND_END: "Strand end missing",
};

export function FaultLocalizationWorkspace({ boxes, canUpload, onShowOnMap }: {
  boxes: Box[];
  canUpload: boolean;
  onShowOnMap: (point: [number, number]) => void;
}) {
  const [enabled, setEnabled] = useState(true);
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [selected, setSelected] = useState<TraceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadList = useCallback(async () => {
    const response = await fetch("/api/p5/otdr/traces", { credentials: "include" });
    if (response.status === 404) { setEnabled(false); return; }
    const data = await response.json().catch(() => []);
    if (!response.ok) throw new Error(data.error ?? "Unable to load OTDR traces.");
    setTraces(data);
  }, []);

  const openTrace = useCallback(async (id: string) => {
    setError("");
    const response = await fetch(`/api/p5/otdr/traces/${id}`, { credentials: "include" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { setError(data.error ?? "Unable to open the trace."); return; }
    setSelected(data);
  }, []);

  useEffect(() => {
    loadList().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to load OTDR traces.")).finally(() => setLoading(false));
  }, [loadList]);

  async function setFaultStatus(faultId: string, status: "REVIEWED" | "RESOLVED" | "PENDING") {
    setError("");
    const response = await fetch(`/api/p5/otdr/faults/${faultId}`, {
      method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { setError(data.error ?? "Unable to update the fault."); return; }
    setSelected((current) => current && { ...current, faults: current.faults.map((f) => (f.id === faultId ? { ...f, status } : f)) });
    await loadList().catch(() => undefined);
  }

  if (!loading && !enabled) {
    return <div className="operations-overview fault-localization">
      <Heading />
      <div className="panel ops-empty">OTDR fault localization is not enabled for this deployment. An administrator can turn it on with P5_OTDR_PARSER_ENABLED.</div>
    </div>;
  }

  return <div className="operations-overview fault-localization">
    <Heading onRefresh={() => { setLoading(true); loadList().catch((r) => setError(r instanceof Error ? r.message : "Unable to refresh.")).finally(() => setLoading(false)); }} loading={loading} />
    {error && <div className="error-banner ops-message" role="alert"><AlertTriangle size={15} />{error}</div>}

    <div className="ops-content-grid fault-top-grid">
      {canUpload
        ? <UploadPanel boxes={boxes} onAnalysed={async (id) => { await loadList().catch(() => undefined); await openTrace(id); }} />
        : <section className="panel ops-panel"><div className="ops-empty">Your role can view OTDR results but not upload traces.</div></section>}
      <section className="panel ops-panel" aria-label="Recent traces">
        <div className="ops-panel-heading"><div><span className="eyebrow">HISTORY</span><h2>Recent traces</h2></div></div>
        {loading && !traces.length ? <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>
          : traces.length ? <ul className="ops-work-list fault-trace-list">
            {traces.slice(0, 8).map((t) => <li key={t.id}>
              <button type="button" className={`fault-trace-button ${selected?.id === t.id ? "active" : ""}`} onClick={() => void openTrace(t.id)} aria-pressed={selected?.id === t.id}>
                <span className="ops-work-main">
                  <strong>{t.fileName}</strong>
                  <span>{t.launch ?? "Unknown launch"}{t.launchBox ? ` · ${t.launchBox}` : ""}</span>
                  <small>
                    <span className={`ops-pill ${t.openFaults ? "ops-critical" : t.faultCount ? "ops-low" : ""}`}>{t.faultCount ? `${t.openFaults} open / ${t.faultCount} fault${t.faultCount === 1 ? "" : "s"}` : "No faults"}</span>
                    {t.affectedCustomers > 0 && <span>{t.affectedCustomers} customer{t.affectedCustomers === 1 ? "" : "s"} affected</span>}
                  </small>
                </span>
                <span className="ops-work-age"><span>{new Date(t.createdAt).toLocaleDateString()}</span><small>{t.uploadedBy?.displayName ?? ""}</small></span>
              </button>
            </li>)}
          </ul> : <div className="ops-empty">No traces uploaded yet.</div>}
      </section>
    </div>

    {selected && <TraceResult trace={selected} canReview={canUpload} onStatus={setFaultStatus} onShowOnMap={onShowOnMap} />}
  </div>;
}

function Heading({ onRefresh, loading }: { onRefresh?: () => void; loading?: boolean }) {
  return <div className="section-heading">
    <div>
      <span className="eyebrow">OTDR FAULT LOCALIZATION</span>
      <h1>Fault localization</h1>
      <p>Upload an OTDR event table to place faults on the documented fiber and see which customers they affect.</p>
    </div>
    {onRefresh && <button type="button" className="soft-button" onClick={onRefresh} disabled={loading}><RefreshCw size={14} /> Refresh</button>}
  </div>;
}

function UploadPanel({ boxes, onAnalysed }: { boxes: Box[]; onAnalysed: (id: string) => Promise<void> }) {
  const [boxId, setBoxId] = useState("");
  const [terminations, setTerminations] = useState<Termination[]>([]);
  const [loadingEnds, setLoadingEnds] = useState(false);
  const [launchEndpointId, setLaunchEndpointId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"file" | "typed">("file");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const hasInput = mode === "file" ? Boolean(file) : typed.trim().length > 0;
  const [error, setError] = useState("");
  const sortedBoxes = useMemo(() => [...boxes].sort((a, b) => (a.type === "POP" ? -1 : 0) - (b.type === "POP" ? -1 : 0) || a.code.localeCompare(b.code)), [boxes]);

  useEffect(() => {
    setLaunchEndpointId("");
    setTerminations([]);
    if (!boxId) return;
    let active = true;
    setLoadingEnds(true);
    fetch(`/api/boxes/${boxId}`, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => { if (active) setTerminations(Array.isArray(d?.terminations) ? d.terminations : []); })
      .catch(() => { if (active) setTerminations([]); })
      .finally(() => { if (active) setLoadingEnds(false); });
    return () => { active = false; };
  }, [boxId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasInput || !launchEndpointId) return;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      if (mode === "file" && file) form.append("file", file);
      else form.append("content", typed);
      form.append("launchEndpointId", launchEndpointId);
      const response = await fetch("/api/p5/otdr/traces", { method: "POST", credentials: "include", body: form });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "The trace could not be analysed.");
      await onAnalysed(data.id);
      setFile(null);
      setTyped("");
      (event.target as HTMLFormElement).reset();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The trace could not be analysed.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel ops-panel" aria-label="Upload a trace">
    <div className="ops-panel-heading"><div><span className="eyebrow">NEW MEASUREMENT</span><h2>Analyse an OTDR trace</h2></div></div>
    <form className="fault-upload-form" onSubmit={submit}>
      <label className="field-label" htmlFor="otdr-box">1. Box where the OTDR was connected</label>
      <select id="otdr-box" className="select-input" value={boxId} onChange={(e) => setBoxId(e.target.value)} required disabled={busy}>
        <option value="">Choose a PoP, closure, FDT or FAT…</option>
        {sortedBoxes.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name} ({b.type})</option>)}
      </select>
      <label className="field-label" htmlFor="otdr-launch">2. Strand tested</label>
      <select id="otdr-launch" className="select-input" value={launchEndpointId} onChange={(e) => setLaunchEndpointId(e.target.value)} required disabled={busy || !boxId || loadingEnds}>
        <option value="">{!boxId ? "Choose a box first" : loadingEnds ? "Loading strand ends…" : terminations.length ? "Choose the strand end…" : "No strand ends are recorded at this box"}</option>
        {terminations.map((t) => <option key={t.id} value={t.id}>{t.strand.cable.code} · F{String(t.strand.number).padStart(2, "0")} · end {t.end}</option>)}
      </select>
      <span className="field-label">3. Event table</span>
      <div className="health-filter fault-mode" role="group" aria-label="How to provide the event table">
        <button type="button" className={`soft-button ${mode === "file" ? "active" : ""}`} aria-pressed={mode === "file"} onClick={() => setMode("file")} disabled={busy}>Upload file</button>
        <button type="button" className={`soft-button ${mode === "typed" ? "active" : ""}`} aria-pressed={mode === "typed"} onClick={() => setMode("typed")} disabled={busy}>Type or paste</button>
      </div>
      {mode === "file"
        ? <input id="otdr-file" aria-label="Event table file (.txt or .csv)" className="text-input" type="file" accept=".txt,.csv,text/plain,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} disabled={busy} />
        : <textarea id="otdr-typed" aria-label="Event table, typed or pasted" className="text-input fault-typed" rows={7} spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} disabled={busy}
            placeholder={"# wavelength: 1310\nSN  Type            Dis. km  Loss dB  Return dB\n3-1 reflective      0.0674   0.18     59.92\n3-2 non-reflective  0.1376   0.46     ---\n3-3 end             1.0069   ---      37.21"} />}
      <p className="fault-format-hint">One row per event under a header row. The distance column must state its unit (m or km), e.g. <code>Dis. km</code> or <code>Distance(m)</code>. Write the type icon as <code>reflective</code>, <code>non-reflective</code> or <code>end</code>; <code>---</code> means no value. Telcordia .sor files are not supported yet.</p>
      {error && <div className="form-error" role="alert">{error}</div>}
      <button type="submit" className="primary-button" disabled={busy || !hasInput || !launchEndpointId}>{busy ? <><LoaderCircle size={14} className="spin" /> Analysing…</> : <><FileUp size={14} /> Analyse trace</>}</button>
    </form>
  </section>;
}

function TraceResult({ trace, canReview, onStatus, onShowOnMap }: {
  trace: TraceDetail;
  canReview: boolean;
  onStatus: (faultId: string, status: "REVIEWED" | "RESOLVED" | "PENDING") => Promise<void>;
  onShowOnMap: (point: [number, number]) => void;
}) {
  const { analysis } = trace;
  const faultRecord = new Map(trace.faults.map((f) => [f.eventIndex, f]));
  const faultIndexes = new Set(analysis.faults.map((f) => f.eventIndex));
  const attention = analysis.attention ?? null;
  const attentionIndexes = new Set((attention ?? []).map((a) => a.eventIndex));
  const affected = new Map(analysis.faults.flatMap((f) => f.affected.map((c) => [c.id, c] as const)));
  const atRisk = new Map(analysis.faults.flatMap((f) => f.atRisk.filter((c) => !affected.has(c.id)).map((c) => [c.id, c] as const)));
  const fiberEnd = [...analysis.events].reverse().find((e) => e.type === "end");

  return <>
    <div className="section-subheading">
      <h2>{trace.fileName}</h2>
      <span>Launched at {analysis.launch.box?.name ?? "an unlocated box"} on {analysis.launch.label}{trace.wavelengthNm ? ` · ${trace.wavelengthNm} nm` : ""} · {new Date(trace.createdAt).toLocaleString()}{trace.uploadedBy ? ` · ${trace.uploadedBy.displayName}` : ""}</span>
    </div>
    <section className="ops-stat-grid" aria-label="Trace summary">
      <Stat icon={Zap} label="Faults found" value={analysis.faults.length}
        detail={`${analysis.events.length} events${attention ? ` · ${attention.length} need${attention.length === 1 ? "s" : ""} attention` : ""}`}
        tone={analysis.faults.length ? "red" : attention?.length ? "amber" : "green"} />
      <Stat icon={Users} label="Customers affected" value={affected.size} detail="Service runs on the faulted strand" tone={affected.size ? "red" : "green"} />
      <Stat icon={AlertTriangle} label="Customers at risk" value={atRisk.size} detail="Other strands in a faulted cable" tone={atRisk.size ? "amber" : "green"} />
      <Stat icon={Route} label="Documented fiber" value={`${fmt(analysis.path.documentedLengthM)} m`} detail={fiberEnd ? `Trace ends at ${fmt(fiberEnd.distanceM)} m` : "Trace reports no fiber end"} tone="blue" />
    </section>

    {analysis.warnings.length > 0 && <section className="panel fault-warnings" aria-label="Warnings">
      {analysis.warnings.map((w) => <p key={w}><CircleHelp size={13} />{w}</p>)}
    </section>}

    <section className="panel ops-panel" aria-label="Faults">
      <div className="ops-panel-heading"><div><span className="eyebrow">FINDINGS</span><h2>{analysis.faults.length ? "Faults on this fiber" : "No faults found"}</h2></div></div>
      {analysis.faults.length ? <ul className="fault-list">
        {analysis.faults.map((fault) => {
          const record = faultRecord.get(fault.eventIndex);
          const point = fault.location.status === "LOCATED" ? fault.location.point : null;
          return <li key={fault.eventIndex} className="fault-card">
            <div className="fault-card-head">
              <span className="ops-pill ops-critical">{REASON_LABEL[fault.reason]}</span>
              {record && <span className={`ops-pill ${STATUS_PILL[record.status] ?? ""}`}>{record.status.toLowerCase()}</span>}
              <span className="fault-distance">{fmt(analysis.events[fault.eventIndex].distanceM)} m</span>
            </div>
            <strong className="fault-where">{fault.described}</strong>
            <p className="fault-detail">{fault.detail}</p>
            {fault.location.status === "LOCATED" && fault.location.notes.map((n) => <p key={n} className="fault-note"><CircleHelp size={12} />{n}</p>)}
            <div className="fault-impact">
              <div><span className="eyebrow">AFFECTED</span>{fault.affected.length ? fault.affected.map((c) => <span key={c.id}>{c.accountRef} · {c.name}</span>) : <span className="muted">None documented</span>}</div>
              <div><span className="eyebrow">AT RISK (SAME CABLE)</span>{fault.atRisk.length ? fault.atRisk.map((c) => <span key={c.id}>{c.accountRef} · {c.name}</span>) : <span className="muted">None documented</span>}</div>
            </div>
            <div className="fault-actions">
              {point && <button type="button" className="soft-button" onClick={() => onShowOnMap(point)}><MapIcon size={14} /> Show on map</button>}
              {canReview && record && record.status === "PENDING" && <button type="button" className="soft-button" onClick={() => void onStatus(record.id, "REVIEWED")}>Mark reviewed</button>}
              {canReview && record && record.status !== "RESOLVED" && <button type="button" className="soft-button" onClick={() => void onStatus(record.id, "RESOLVED")}><CheckCircle2 size={14} /> Resolve</button>}
              {canReview && record && record.status === "RESOLVED" && <button type="button" className="text-action" onClick={() => void onStatus(record.id, "PENDING")}>Reopen</button>}
            </div>
          </li>;
        })}
      </ul> : <p className="ops-sla-clear">No event exceeded the loss threshold, none was marked as a fault, and the fiber does not end early.</p>}
    </section>

    <section className="panel ops-panel" aria-label="Needs attention">
      <div className="ops-panel-heading"><div><span className="eyebrow">BELOW FAULT LEVEL</span><h2>{attention === null ? "Needs attention" : attention.length ? `Needs attention (${attention.length})` : "Nothing needs attention"}</h2></div></div>
      {attention === null
        ? <p className="fault-note"><CircleHelp size={12} />This trace was analysed before splice and connector limits were checked. Upload it again to check them.</p>
        : attention.length ? <ul className="ops-work-list fault-attention-list">
          {attention.map((item) => <li key={item.eventIndex}>
            <div className="ops-work-main">
              <strong>{item.described}</strong>
              <span>{item.detail}</span>
              <small><span className="ops-pill ops-high">{analysis.events[item.eventIndex].rawType}</span><span>event {item.eventIndex + 1}</span></small>
            </div>
            <div className="health-metric fault-attention-metric"><strong>{analysis.events[item.eventIndex].lossDb?.toFixed(2)} dB</strong><small>limit {item.limitDb} dB</small></div>
          </li>)}
        </ul>
        : <p className="ops-sla-clear">Every splice is within 0.3 dB and every connector within 0.75 dB.</p>}
    </section>

    <div className="ops-content-grid">
      <section className="panel ops-panel" aria-label="Events">
        <div className="ops-panel-heading"><div><span className="eyebrow">TRACE</span><h2>Events</h2></div></div>
        <div className="table-wrap">
          <table className="data-table fault-event-table">
            <thead><tr><th>#</th><th>Event</th><th className="num">Distance (m)</th><th className="num">Loss (dB)</th><th>Location</th></tr></thead>
            <tbody>
              {analysis.events.map((e) => <tr key={e.index} className={faultIndexes.has(e.index) ? "is-fault" : attentionIndexes.has(e.index) ? "is-attention" : ""}>
                <td>{e.index + 1}</td>
                <td>{e.rawType}</td>
                <td className="num">{fmt(e.distanceM)}</td>
                <td className="num">{e.lossDb === null ? "—" : e.lossDb.toFixed(2)}</td>
                <td>{e.described}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel ops-panel" aria-label="Documented path">
        <div className="ops-panel-heading"><div><span className="eyebrow">RECORDS</span><h2>Documented path</h2></div></div>
        <ol className="fault-path">
          {analysis.path.segments.map((s, i) => <li key={`${s.cableCode}-${i}`}>
            {s.viaSplitter && <span className="fault-path-splitter">via splitter {s.viaSplitter}</span>}
            <strong>{s.cableCode} F{String(s.strandNumber).padStart(2, "0")}</strong>
            <span>{s.from ?? "unattached end"} → {s.to ?? "unattached end"}</span>
            <small>{fmt(s.startM)} m{ s.lengthM !== null ? ` + ${fmt(s.lengthM)} m` : " + unknown"} · {s.lengthBasis.toLowerCase()} length</small>
          </li>)}
        </ol>
        <p className="fault-note"><CircleHelp size={12} />{STOP_LABEL[analysis.path.stop.reason] ?? analysis.path.stop.reason}: {analysis.path.stop.detail}</p>
      </section>
    </div>
  </>;
}

function Stat({ icon: Icon, label, value, detail, tone }: { icon: typeof Zap; label: string; value: number | string; detail: string; tone: "red" | "amber" | "green" | "blue" }) {
  return <article className="panel ops-stat-card">
    <span className={`ops-stat-icon ops-tone-${tone}`}><Icon size={16} /></span>
    <span className="ops-stat-label">{label}</span>
    <strong>{value}</strong>
    <small>{detail}</small>
  </article>;
}

const fmt = (metres: number) => metres.toLocaleString(undefined, { maximumFractionDigits: 1 });
