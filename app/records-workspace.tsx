"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Cable, LoaderCircle, Plus, ScanSearch, UserPlus, Users, X } from "lucide-react";
import { StagedImportPanel } from "@/app/import-panel";
import { statusTone } from "@/app/status";
import type { NetworkAsset } from "@/app/map-canvas";
import { parseCoordinates } from "@/lib/coordinates";

type StrandRef = { id: string; number: number; state: string; cable: { id: string; code: string; name: string; type?: string } };
type EndpointRef = { id: string; end: string; strand: StrandRef };
type Customer = { id: string; accountRef: string; name: string; phone: string | null; address: string | null; latitude: number | null; longitude: number | null; status: string };
type Splitter = {
  id: string;
  name: string;
  ratio: number;
  kind?: string;
  connector?: string | null;
  status: string;
  inputEndpoint: EndpointRef;
  /** endpoint is null when the output is a port (a customer drop plugs in, or free). */
  outputs: { id: string; number: number; endpoint: EndpointRef | null; customer: { id: string; accountRef: string; name: string } | null }[];
};
type BoxRecord = {
  box: { id: string; code: string; name: string; type: string; status: string };
  terminations: EndpointRef[];
  splices: { id: string; status: string; endpointA: EndpointRef; endpointB: EndpointRef }[];
  ports: { id: string; number: number; note: string | null; customer: Customer | null; strand: StrandRef | null; dropStrand: StrandRef | null }[];
  splitters: Splitter[];
  reservations: { id: string; portNumber: number; status: string; expiresAt: string; customer: { id: string; accountRef: string; name: string } | null; reservedBy: { displayName: string } | null }[];
};
type StrandRow = { id: string; number: number; cable: { id: string; code: string; name: string; type: string }; endpoints: { id: string; end: string; assetId: string | null; customerId: string | null }[] };
type OpticalBudgetResult = {
  direction: "DOWNSTREAM" | "UPSTREAM";
  wavelengthNm: number;
  assessment: "PASS" | "WARNING" | "FAIL" | "INCOMPLETE";
  breakdown: { kind: string; label: string; quantity: number | null; unitLossDb: number | null; totalLossDb: number; uncertain: boolean }[];
  cableLengthMeters: number;
  cableLengthBasis: string;
  totalLossDb: number;
  transmitterPowerDbm: number | null;
  predictedReceiveDbm: number | null;
  receiverSensitivityDbm: number | null;
  marginToSensitivityDb: number | null;
  receiverOverloadDbm: number | null;
  missing: string[];
  uncertain: string[];
  assumptions: string[];
};
type ServiceTrace = {
  status: string;
  note: string;
  customer: { accountRef: string; name: string };
  port: { number: number; fat: { name: string; code: string } };
  route: { kind: string; label: string }[];
  reachablePops: { id: string; name: string; code: string }[];
  reachedBoxes: { id: string; name: string; code: string; type: string }[];
  opticalBudget?: { downstream: OpticalBudgetResult; upstream: OpticalBudgetResult } | null;
};

export const BOX_TYPES = ["POP", "FDT", "FAT", "CLOSURE", "TERMINAL"];
const SPLITTER_RATIOS = [2, 4, 8, 16, 32, 64];
const MIN_PORTS = 8;
const strandLabel = (strand: StrandRef) => `${strand.cable.code} · F${String(strand.number).padStart(2, "0")}`;
const endpointLabel = (endpoint: EndpointRef) => `${strandLabel(endpoint.strand)} · end ${endpoint.end}`;

export function RecordsWorkspace({ assets, canEdit, canManage, canReserve, initialBoxId, onImported }: { assets: NetworkAsset[]; canEdit: boolean; canManage: boolean; canReserve?: boolean; initialBoxId?: string | null; onImported?: () => void | Promise<void> }) {
  const boxes = useMemo(() => assets.filter((asset) => BOX_TYPES.includes(asset.type)).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)), [assets]);
  const [boxId, setBoxId] = useState(initialBoxId ?? "");
  const [record, setRecord] = useState<BoxRecord | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [strands, setStrands] = useState<StrandRow[]>([]);
  const [endpointToAdd, setEndpointToAdd] = useState("");
  const [splitterName, setSplitterName] = useState("");
  const [splitterRatio, setSplitterRatio] = useState(8);
  const [splitterKind, setSplitterKind] = useState<"PLC" | "FBT">("PLC");
  const [splitterConnector, setSplitterConnector] = useState("SC/APC");
  const [splitterInputId, setSplitterInputId] = useState("");
  const [splitterOutputIds, setSplitterOutputIds] = useState<string[]>([]);
  const [showCustomerForm, setShowCustomerForm] = useState(false);
  const [serviceTrace, setServiceTrace] = useState<ServiceTrace | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const activeBoxId = boxes.some((box) => box.id === boxId) ? boxId : boxes[0]?.id || "";

  const loadCustomers = useCallback(async () => {
    const customerResponse = await fetch("/api/customers");
    if (customerResponse.ok) setCustomers(await customerResponse.json());
  }, []);

  // Only the strands this screen uses: those with an end in the selected box
  // (feed and drop strands) and those with an end not yet placed in any box.
  const loadStrands = useCallback(async () => {
    const query = activeBoxId ? `assetId=${encodeURIComponent(activeBoxId)}&unlocated=1` : "unlocated=1";
    const strandResponse = await fetch(`/api/strands?${query}`);
    if (strandResponse.ok) setStrands(await strandResponse.json());
  }, [activeBoxId]);

  const loadShared = useCallback(async () => {
    await Promise.all([loadCustomers(), loadStrands()]);
  }, [loadCustomers, loadStrands]);

  const loadRecord = useCallback(async () => {
    if (!activeBoxId) return;
    const response = await fetch(`/api/boxes/${activeBoxId}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Could not load box record.");
    setRecord(data);
  }, [activeBoxId]);

  useEffect(() => { loadCustomers().catch((reason) => setError(reason.message)); }, [loadCustomers]);
  useEffect(() => { loadStrands().catch((reason) => setError(reason.message)); }, [loadStrands]);
  useEffect(() => { loadRecord().catch((reason) => setError(reason.message)); }, [loadRecord]);

  async function send(url: string, method: string, body: unknown) {
    setBusy(true); setError("");
    try {
      const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Request failed.");
      await Promise.all([loadRecord(), loadShared()]);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Request failed.");
      return false;
    } finally { setBusy(false); }
  }

  const unassignedEnds = strands.flatMap((strand) => strand.endpoints.filter((endpoint) => !endpoint.assetId && !endpoint.customerId).map((endpoint) => ({ id: endpoint.id, label: `${strand.cable.code} · F${String(strand.number).padStart(2, "0")} · end ${endpoint.end}` })));
  const isFat = record?.box.type === "FAT";
  const portCount = Math.max(MIN_PORTS, ...(record?.ports.map((port) => port.number) ?? []));
  const portsByNumber = new Map(record?.ports.map((port) => [port.number, port]));
  const customersConnected = new Set(record?.ports.filter((port) => port.customer).map((port) => port.customer!.id)).size;
  const terminatedHere = new Set(record?.terminations.map((item) => item.strand.id));
  const feedStrands = strands.filter((strand) => terminatedHere.has(strand.id));
  const usedSplitterEnds = new Set(record?.splitters.filter((splitter) => splitter.status !== "RETIRED").flatMap((splitter) => [
    splitter.inputEndpoint.id,
    ...splitter.outputs.flatMap((output) => output.endpoint ? [output.endpoint.id] : []),
  ]));
  const availableSplitterEnds = record?.terminations.filter((endpoint) => !usedSplitterEnds.has(endpoint.id)) ?? [];
  const dropStrands = strands.filter((strand) =>
    strand.cable.type === "CABLE"
    && strand.endpoints.length === 2
    && strand.endpoints.some((endpoint) => endpoint.assetId === record?.box.id)
    && strand.endpoints.some((endpoint) => endpoint.assetId === null && !endpoint.customerId)
  );

  async function addCustomer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const location = String(form.get("location") ?? "").trim();
    const coordinate = location ? parseCoordinates(location) : null;
    if (location && !coordinate) { setError("Enter the customer location as latitude, longitude, e.g. 6.6918, 3.5912."); return; }
    const ok = await send("/api/customers", "POST", {
      accountRef: String(form.get("accountRef") ?? ""),
      name: String(form.get("name") ?? ""),
      phone: String(form.get("phone") ?? ""),
      address: String(form.get("address") ?? ""),
      ...(coordinate ? { latitude: coordinate.latitude, longitude: coordinate.longitude } : {}),
    });
    if (ok) setShowCustomerForm(false);
  }

  async function createSplitter() {
    if (!record || !splitterName.trim() || !splitterInputId) return;
    const ok = await send("/api/splitters", "POST", {
      boxId: record.box.id,
      name: splitterName,
      ratio: splitterRatio,
      kind: splitterKind,
      connector: splitterConnector || null,
      inputEndpointId: splitterInputId,
      outputEndpointIds: splitterOutputIds,
    });
    if (ok) {
      setSplitterName("");
      setSplitterInputId("");
      setSplitterOutputIds([]);
    }
  }

  async function updateSplitterStatus(id: string, status: "COMMISSIONED" | "RETIRED") {
    await send(`/api/splitters/${id}`, "PATCH", { status });
  }

  async function updateSplitter(splitter: Splitter, input: { name: string; ratio: number }) {
    await send(`/api/splitters/${splitter.id}`, "PATCH", input);
  }

  async function deleteSplitter(splitter: Splitter) {
    if (!window.confirm(`Delete proposed splitter "${splitter.name}"?`)) return;
    await send(`/api/splitters/${splitter.id}`, "DELETE", {});
  }

  async function tracePort(portId: string) {
    setError("");
    const response = await fetch(`/api/connections/trace?portId=${encodeURIComponent(portId)}`);
    const data = await response.json();
    if (!response.ok) {
      setError(data.error ?? "Could not trace this customer service.");
      return;
    }
    setServiceTrace(data);
  }

  async function deleteCustomer(customer: Customer) {
    if (!window.confirm(`Delete customer "${customer.accountRef} · ${customer.name}"? Assigned customers cannot be deleted.`)) return;
    await send(`/api/customers/${customer.id}`, "DELETE", {});
  }

  async function deletePort(number: number) {
    if (!record || !window.confirm(`Delete empty FAT port record ${number}? Assigned ports must be cleared first.`)) return;
    await send("/api/ports", "DELETE", { fatId: record.box.id, number });
  }

  return (
    <div className="connections-page records-page">
      <div className="section-heading">
        <div><span className="eyebrow">STRAND &amp; CUSTOMER RECORDS</span><h1>Box records</h1><p>Track which strands end in each box, where they are spliced, and which customers hang off each FAT.</p></div>
        <select className="select-input records-picker" aria-label="Box" value={activeBoxId} onChange={(event) => { setBoxId(event.target.value); setRecord(null); setServiceTrace(null); setSplitterInputId(""); setSplitterOutputIds([]); }}>
          {boxes.map((box) => <option key={box.id} value={box.id}>{box.type} · {box.name} ({box.code})</option>)}
        </select>
      </div>
      {boxes.length === 0 && <div className="empty-state">No PoP, FDT, FAT or closure exists yet. Place one on the map, or import a file below.</div>}
      {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError("")} aria-label="Dismiss"><X size={15} /></button></div>}
      {canManage && <StagedImportPanel onImported={onImported} />}
      {record && <>
        <div className="records-summary">
          <span><strong>{record.terminations.length}</strong> strand ends</span>
          <span><strong>{record.splices.length}</strong> splices</span>
          {isFat && <span><strong>{customersConnected}</strong> customers on <strong>{record.ports.filter((port) => port.customer).length}</strong>/{portCount} ports</span>}
          {busy && <LoaderCircle size={14} className="spin" />}
        </div>
        <div className="connections-grid">
          <section className="panel splice-panel">
            <div className="panel-heading"><div className="mini-icon green"><Cable size={17} /></div><div><h2>Strands in this box</h2><p>Cable fibers that terminate or pass through here</p></div></div>
            {record.terminations.length === 0 ? <div className="empty-state">No strand ends recorded for this box.</div> :
              <div className="table-wrap"><table><thead><tr><th>Cable / strand</th><th>End</th><th /></tr></thead><tbody>{record.terminations.map((item) => <tr key={item.id}>
                <td>{strandLabel(item.strand)} <small>{item.strand.cable.name}</small></td><td>{item.end}</td>
                <td>{canManage && <button className="text-action danger-action" disabled={busy} onClick={() => send(`/api/endpoints/${item.id}`, "PATCH", { assetId: null })}>Remove</button>}</td>
              </tr>)}</tbody></table></div>}
            {canManage && <>
              <label className="field-label" htmlFor="end-add">Record a strand end here</label>
              <select id="end-add" className="select-input" value={endpointToAdd} onChange={(event) => setEndpointToAdd(event.target.value)}>
                <option value="">Choose a strand end without a location</option>
                {unassignedEnds.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
              <button className="primary-button full-button" disabled={!endpointToAdd || busy} onClick={async () => { if (await send(`/api/endpoints/${endpointToAdd}`, "PATCH", { assetId: record.box.id })) setEndpointToAdd(""); }}><Plus size={15} /> Add to this box</button>
            </>}
          </section>
          <section className="panel strand-panel">
            <div className="panel-heading"><div className="mini-icon blue"><Cable size={17} /></div><div><h2>Splices at this box</h2><p>Which strands are joined together here</p></div></div>
            {record.splices.length === 0 ? <div className="empty-state">No splices logged here. Choose this box as the splice location in Connections.</div> :
              <div className="table-wrap"><table><thead><tr><th>Strand A</th><th>Strand B</th><th>Status</th></tr></thead><tbody>{record.splices.map((splice) => <tr key={splice.id}>
                <td>{strandLabel(splice.endpointA.strand)} · {splice.endpointA.end}</td><td>{strandLabel(splice.endpointB.strand)} · {splice.endpointB.end}</td>
                <td><span className={`state-pill ${statusTone(splice.status)}`}>{splice.status}</span></td>
              </tr>)}</tbody></table></div>}
          </section>
        </div>
        <section className="panel splitter-panel">
          <div className="panel-heading"><div className="mini-icon violet"><Cable size={17} /></div><div><h2>Optical splitters</h2><p>Choose the splitter type and ratio and the core that feeds it. Outputs are customer ports unless you send them on to outgoing cores (an FDT feeding FATs). Link a customer to each port. New splitters remain proposed until field-checked.</p></div></div>
          {record.splitters.length === 0 ? <div className="empty-state">No splitters recorded in this box.</div> :
            <div className="splitter-list">{record.splitters.map((splitter) => <div className="splitter-row" key={splitter.id}>
              <div className="splitter-details">
                <strong>{splitter.name} <span>{splitter.kind ?? "PLC"} 1:{splitter.ratio}{splitter.connector ? ` · ${splitter.connector}` : ""}</span></strong>
                <small>{splitter.outputs.filter((o) => o.customer).length} of {splitter.outputs.filter((o) => !o.endpoint).length} ports with a customer{splitter.outputs.some((o) => o.endpoint) ? ` · ${splitter.outputs.filter((o) => o.endpoint).length} outputs feeding cores` : ""}</small>
                <small>Input: {endpointLabel(splitter.inputEndpoint)}</small>
                <div className="splitter-output-list">
                  {splitter.outputs.map((output) => <SplitterOutputCustomerRow
                    key={`${output.id}-${output.customer?.id ?? ""}`}
                    splitter={splitter}
                    output={output}
                    customers={customers}
                    canManage={canManage}
                    busy={busy}
                    onSave={(customerId) => send(`/api/splitters/${splitter.id}`, "PATCH", { outputCustomers: [{ outputId: output.id, customerId }] })}
                  />)}
                </div>
              </div>
              <span className={`state-pill ${statusTone(splitter.status)}`}>{splitter.status}</span>
              {canManage && splitter.status === "PROPOSED" && <>
                <SplitterEditor splitter={splitter} disabled={busy} onSave={(input) => updateSplitter(splitter, input)} />
                <button className="text-action" disabled={busy} onClick={() => updateSplitterStatus(splitter.id, "COMMISSIONED")}>Commission</button>
                <button className="text-action danger-action" disabled={busy} onClick={() => deleteSplitter(splitter)}>Delete</button>
              </>}
              {canManage && splitter.status === "COMMISSIONED" && <button className="text-action danger-action" disabled={busy} onClick={() => updateSplitterStatus(splitter.id, "RETIRED")}>Retire</button>}
            </div>)}</div>}
          {canEdit && <div className="splitter-form">
            <label className="field-label" htmlFor="splitter-name">New splitter name</label>
            <input id="splitter-name" className="text-input" value={splitterName} maxLength={80} placeholder="e.g. Splitter 1" onChange={(event) => setSplitterName(event.target.value)} />
            <div className="form-row">
              <div><label className="field-label" htmlFor="splitter-kind">Type</label>
                <select id="splitter-kind" className="select-input" value={splitterKind} onChange={(event) => setSplitterKind(event.target.value as "PLC" | "FBT")}><option value="PLC">PLC (planar, even split)</option><option value="FBT">FBT (fused)</option></select></div>
              <div><label className="field-label" htmlFor="splitter-ratio">Ratio</label>
                <select id="splitter-ratio" className="select-input" value={splitterRatio} onChange={(event) => setSplitterRatio(Number(event.target.value))}>
                  {SPLITTER_RATIOS.map((ratio) => <option key={ratio} value={ratio}>1:{ratio}</option>)}
                </select></div>
              <div><label className="field-label" htmlFor="splitter-connector">Connector</label>
                <select id="splitter-connector" className="select-input" value={splitterConnector} onChange={(event) => setSplitterConnector(event.target.value)}>
                  {["SC/APC", "SC/UPC", "LC/APC", "LC/UPC"].map((c) => <option key={c} value={c}>{c}</option>)}<option value="">Spliced (no connector)</option>
                </select></div>
            </div>
            <label className="field-label" htmlFor="splitter-input">Input: the core that feeds it</label>
            <select id="splitter-input" className="select-input" value={splitterInputId} onChange={(event) => { setSplitterInputId(event.target.value); setSplitterOutputIds((current) => current.filter((id) => id !== event.target.value)); }}>
              <option value="">Choose an unassigned end</option>
              {availableSplitterEnds.map((endpoint) => <option key={endpoint.id} value={endpoint.id}>{endpointLabel(endpoint)}</option>)}
            </select>
            <label className="field-label" htmlFor="splitter-outputs">Outputs sent on to outgoing cores (optional)</label>
            <select id="splitter-outputs" className="select-input splitter-output-select" multiple size={Math.min(5, Math.max(2, availableSplitterEnds.length))} value={splitterOutputIds} onChange={(event) => setSplitterOutputIds(Array.from(event.target.selectedOptions, (option) => option.value).slice(0, splitterRatio))}>
              {availableSplitterEnds.filter((endpoint) => endpoint.id !== splitterInputId).map((endpoint) => <option key={endpoint.id} value={endpoint.id}>{endpointLabel(endpoint)}</option>)}
            </select>
            <p className="subtle-note">Leave empty in a FAT: all {splitterRatio} outputs become customer ports. In an FDT, pick the cores going on to FATs (up to {splitterRatio}); outputs 1–{splitterOutputIds.length || "n"} feed them and the rest stay ports. Commission only after the physical splitter and port mapping are confirmed.</p>
            <button className="primary-button full-button" disabled={busy || !splitterName.trim() || !splitterInputId} onClick={createSplitter}><Plus size={15} /> Save proposed splitter</button>
          </div>}
        </section>
        {isFat && <section className="panel proposals-panel">
          <div className="panel-heading">
            <div className="mini-icon amber"><Users size={17} /></div><div><h2>FAT ports &amp; customers</h2><p>Assign each customer a network strand and a separate drop-cable strand</p></div>
            {canEdit && <button className="soft-button" style={{ marginLeft: "auto" }} onClick={() => setShowCustomerForm((open) => !open)}><UserPlus size={14} /> New customer</button>}
          </div>
          {showCustomerForm && <form className="customer-form" onSubmit={addCustomer}>
            <input className="text-input" name="accountRef" placeholder="Account ref *" required maxLength={60} />
            <input className="text-input" name="name" placeholder="Customer name *" required maxLength={160} />
            <input className="text-input" name="phone" placeholder="Phone" maxLength={40} />
            <input className="text-input" name="address" placeholder="Address" maxLength={300} />
            <input className="text-input" name="location" placeholder="Location: lat, lng (shows on map)" maxLength={60} />
            <button className="primary-button" disabled={busy}>Save customer</button>
          </form>}
          {canManage && <div className="customer-directory">
            <h3>Customer records</h3>
            {customers.length === 0 ? <div className="empty-state">No customers in this organization.</div> :
              <div className="table-wrap"><table><thead><tr><th>Account</th><th>Name</th><th>Phone</th><th>Address</th><th>Location</th><th /></tr></thead><tbody>
                {customers.map((customer) => <CustomerManagementRow key={customer.id} customer={customer} busy={busy}
                  onSave={(input) => send(`/api/customers/${customer.id}`, "PATCH", input)}
                  onDelete={() => deleteCustomer(customer)} onInvalid={setError} />)}
              </tbody></table></div>}
          </div>}
          <ReservationsPanel reservations={record.reservations} portCount={portCount} customers={customers} canReserve={canReserve ?? canEdit} busy={busy}
            onReserve={(portNumber, customerId, expiresInHours) => send("/api/reservations", "POST", { fatId: record.box.id, portNumber, customerId, expiresInHours })}
            onCancel={(reservationId) => send("/api/reservations", "PATCH", { reservationId, operation: "CANCEL" })} />
          <div className="table-wrap"><table><thead><tr><th>Port</th><th>Customer</th><th>Network strand</th><th>Drop cable</th><th>Note</th><th>Actions</th></tr></thead><tbody>
            {Array.from({ length: portCount }, (_, index) => index + 1).map((number) => {
              const port = portsByNumber.get(number);
              return <PortRow key={`${record.box.id}-${number}-${port?.customer?.id ?? ""}-${port?.strand?.id ?? ""}-${port?.dropStrand?.id ?? ""}`} number={number} port={port} customers={customers} feedStrands={feedStrands} dropStrands={dropStrands} canManage={canManage} busy={busy}
                onSave={(customerId, strandId, dropStrandId, note) => send("/api/ports", "PUT", { fatId: record.box.id, number, customerId, strandId, dropStrandId, note })}
                onDelete={() => deletePort(number)} onTrace={tracePort} />;
            })}
          </tbody></table></div>
          {feedStrands.length === 0 && <p className="subtle-note">Record the feeder cable&apos;s strand end in this box above to choose a feeding strand.</p>}
          {dropStrands.length === 0 && <p className="subtle-note">To trace a customer to a PoP, create a separate drop-cable strand and record one of its ends at this FAT.</p>}
          {serviceTrace && <div className="service-trace">
            <div className="service-trace-heading">
              <div><span className={`state-pill ${statusTone(serviceTrace.status)}`}>{serviceTrace.status}</span><strong>{serviceTrace.customer.accountRef} · Port {serviceTrace.port.number}</strong></div>
              <span>{serviceTrace.port.fat.name}</span>
            </div>
            {serviceTrace.route.length > 0 && <ol className="service-trace-route">{serviceTrace.route.map((step, index) => <li key={`${index}-${step.kind}`}><span>{step.kind}</span>{step.label}</li>)}</ol>}
            {serviceTrace.status === "INCOMPLETE" && serviceTrace.reachedBoxes.length > 0 && <p className="subtle-note">Reachable boxes: {serviceTrace.reachedBoxes.map((box) => box.name).join(" · ")}</p>}
            <p className="subtle-note">{serviceTrace.note}</p>
            {serviceTrace.opticalBudget && <div className="optical-budget">
              <strong>Estimated optical budget</strong>
              <p className="subtle-note">Estimate from recorded topology and configurable assumptions — not a measured optical power. Cable length basis: {serviceTrace.opticalBudget.downstream.cableLengthBasis.toLowerCase()} ({(serviceTrace.opticalBudget.downstream.cableLengthMeters / 1000).toFixed(2)} km).</p>
              {[serviceTrace.opticalBudget.downstream, serviceTrace.opticalBudget.upstream].map((budget) => (
                <details key={budget.direction} className="optical-budget-direction">
                  <summary>
                    <span className={`state-pill ${statusTone(budget.assessment)}`}>{budget.assessment}</span>
                    <span>{budget.direction === "DOWNSTREAM" ? "Downstream" : "Upstream"} · {budget.wavelengthNm} nm</span>
                    <span className="subtle-note">
                      {budget.predictedReceiveDbm !== null ? `Rx ${budget.predictedReceiveDbm} dBm · ` : ""}loss {budget.totalLossDb} dB{budget.marginToSensitivityDb !== null ? ` · margin ${budget.marginToSensitivityDb} dB` : ""}
                    </span>
                  </summary>
                  <table className="data-table"><tbody>
                    {budget.breakdown.map((line, index) => (
                      <tr key={`${budget.direction}-${index}`}>
                        <td>{line.label}{line.uncertain ? " (estimated)" : ""}</td>
                        <td>{line.unitLossDb !== null && line.quantity !== null && line.kind !== "MARGIN" ? `${line.quantity} × ${line.unitLossDb} dB` : ""}</td>
                        <td>{line.totalLossDb} dB</td>
                      </tr>
                    ))}
                    <tr><td><strong>Total estimated loss</strong></td><td></td><td><strong>{budget.totalLossDb} dB</strong></td></tr>
                    {budget.transmitterPowerDbm !== null && <tr><td>Transmitter power</td><td></td><td>{budget.transmitterPowerDbm} dBm</td></tr>}
                    {budget.predictedReceiveDbm !== null && <tr><td>Predicted receive level</td><td></td><td>{budget.predictedReceiveDbm} dBm</td></tr>}
                    {budget.receiverSensitivityDbm !== null && <tr><td>Receiver sensitivity</td><td></td><td>{budget.receiverSensitivityDbm} dBm</td></tr>}
                    {budget.receiverOverloadDbm !== null && <tr><td>Receiver overload</td><td></td><td>{budget.receiverOverloadDbm} dBm</td></tr>}
                  </tbody></table>
                  {budget.missing.length > 0 && <p className="incomplete-note">Missing: {budget.missing.join(" ")}</p>}
                  {budget.uncertain.length > 0 && <p className="subtle-note">Uncertain: {budget.uncertain.join(" ")}</p>}
                  {budget.assumptions.length > 0 && <p className="subtle-note">Assumptions: {budget.assumptions.join(" ")}</p>}
                </details>
              ))}
            </div>}
          </div>}
        </section>}
      </>}
    </div>
  );
}

function ReservationsPanel({ reservations, portCount, customers, canReserve, busy, onReserve, onCancel }: {
  reservations: BoxRecord["reservations"];
  portCount: number;
  customers: Customer[];
  canReserve: boolean;
  busy: boolean;
  onReserve: (portNumber: number, customerId: string | null, expiresInHours: number) => Promise<boolean>;
  onCancel: (reservationId: string) => Promise<boolean>;
}) {
  const openReservations = reservations.filter((reservation) => reservation.status === "OPEN");
  const history = reservations.filter((reservation) => reservation.status !== "OPEN").slice(0, 20);
  const reservedPorts = new Set(openReservations.map((reservation) => reservation.portNumber));
  const freePorts = Array.from({ length: portCount }, (_, index) => index + 1).filter((number) => !reservedPorts.has(number));
  const [portNumber, setPortNumber] = useState(freePorts[0] ?? 1);
  const [customerId, setCustomerId] = useState("");
  const [expiresInHours, setExpiresInHours] = useState(72);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!reservedPorts.has(portNumber)) return;
    const next = freePorts[0];
    if (next !== undefined) setPortNumber(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reservations.length, portCount]);

  return <section className="panel proposals-panel">
    <div className="panel-heading"><div className="mini-icon amber"><Users size={17} /></div><div><h2>Capacity reservations</h2><p>Temporary holds on free ports — they lapse automatically at expiry and never affect commissioned services</p></div></div>
    {openReservations.length === 0 ? <div className="empty-state">No open reservations on this terminal.</div> :
      <div className="table-wrap"><table><thead><tr><th>Port</th><th>Prospect</th><th>Reserved by</th><th>Expires</th><th /></tr></thead><tbody>
        {openReservations.map((reservation) => <tr key={reservation.id}>
          <td><strong>{reservation.portNumber}</strong></td>
          <td>{reservation.customer ? `${reservation.customer.name} (${reservation.customer.accountRef})` : "—"}</td>
          <td>{reservation.reservedBy?.displayName ?? "—"}</td>
          <td title={new Date(reservation.expiresAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos" })}>{formatExpiry(reservation.expiresAt)}</td>
          <td>{canReserve && <button className="text-action danger-action" disabled={busy || saving} onClick={async () => { setSaving(true); try { await onCancel(reservation.id); } finally { setSaving(false); } }}>Cancel</button>}</td>
        </tr>)}
      </tbody></table></div>}
    {canReserve && <form className="customer-form" onSubmit={async (event) => {
      event.preventDefault();
      if (!Number.isInteger(portNumber) || portNumber < 1) return;
      setSaving(true);
      try {
        const ok = await onReserve(portNumber, customerId || null, Math.max(1, Math.min(24 * 30, Math.floor(expiresInHours) || 72)));
        if (ok) setCustomerId("");
      } finally { setSaving(false); }
    }}>
      <select className="select-input" aria-label="Reserved port" value={portNumber} onChange={(event) => setPortNumber(Number(event.target.value))} disabled={busy || saving || freePorts.length === 0}>
        {freePorts.map((number) => <option key={number} value={number}>Port {number}</option>)}
      </select>
      <select className="select-input" aria-label="Prospect customer" value={customerId} onChange={(event) => setCustomerId(event.target.value)} disabled={busy || saving}>
        <option value="">No prospect linked</option>
        {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name} ({customer.accountRef})</option>)}
      </select>
      <input className="text-input" aria-label="Hold duration in hours" type="number" min={1} max={720} value={expiresInHours} onChange={(event) => setExpiresInHours(Number(event.target.value))} disabled={busy || saving} />
      <button className="primary-button" disabled={busy || saving || freePorts.length === 0}>Hold port</button>
    </form>}
    {!canReserve && <p className="subtle-note">Your role cannot hold terminal capacity.</p>}
    {history.length > 0 && <details className="optical-budget-direction"><summary>Reservation history ({history.length})</summary>
      <div className="table-wrap"><table><thead><tr><th>Port</th><th>Status</th><th>Prospect</th><th>Expired / closed</th></tr></thead><tbody>
        {history.map((reservation) => <tr key={reservation.id}>
          <td>{reservation.portNumber}</td>
          <td><span className={`state-pill ${statusTone(reservation.status)}`}>{reservation.status}</span></td>
          <td>{reservation.customer ? `${reservation.customer.name} (${reservation.customer.accountRef})` : "—"}</td>
          <td>{new Date(reservation.expiresAt).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" })}</td>
        </tr>)}
      </tbody></table></div>
    </details>}
  </section>;
}

function formatExpiry(iso: string) {
  const diffMs = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(diffMs)) return "—";
  if (diffMs <= 0) return "Expired — releases on next check";
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 1) return `in ${Math.max(1, Math.floor(diffMs / 60_000))} min`;
  if (hours < 48) return `in ${hours} h`;
  return `in ${Math.floor(hours / 24)} d`;
}

function PortRow({ number, port, customers, feedStrands, dropStrands, canManage, busy, onSave, onDelete, onTrace }: {
  number: number;
  port?: BoxRecord["ports"][number];
  customers: Customer[];
  feedStrands: StrandRow[];
  dropStrands: StrandRow[];
  canManage: boolean;
  busy: boolean;
  onSave: (customerId: string | null, strandId: string | null, dropStrandId: string | null, note: string | null) => void;
  onDelete: () => void;
  onTrace: (portId: string) => void;
}) {
  const [customerId, setCustomerId] = useState(port?.customer?.id ?? "");
  const [strandId, setStrandId] = useState(port?.strand?.id ?? "");
  const [dropStrandId, setDropStrandId] = useState(port?.dropStrand?.id ?? "");
  const [note, setNote] = useState(port?.note ?? "");
  const dirty = customerId !== (port?.customer?.id ?? "") || strandId !== (port?.strand?.id ?? "")
    || dropStrandId !== (port?.dropStrand?.id ?? "") || note !== (port?.note ?? "");
  const dropOptions = port?.dropStrand && !dropStrands.some((strand) => strand.id === port.dropStrand?.id)
    ? [...dropStrands, port.dropStrand]
    : dropStrands;
  return <tr>
    <td><strong>{number}</strong></td>
    <td><select className="select-input compact" aria-label={`Customer for port ${number}`} disabled={!canManage} value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
      <option value="">— free —</option>
      {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name} ({customer.accountRef})</option>)}
    </select></td>
    <td><select className="select-input compact" aria-label={`Network strand for port ${number}`} disabled={!canManage} value={strandId} onChange={(event) => setStrandId(event.target.value)}>
      <option value="">—</option>
      {feedStrands.map((strand) => <option key={strand.id} value={strand.id}>{strand.cable.code} · F{String(strand.number).padStart(2, "0")}</option>)}
    </select></td>
    <td><select className="select-input compact" aria-label={`Drop cable for port ${number}`} disabled={!canManage} value={dropStrandId} onChange={(event) => setDropStrandId(event.target.value)}>
      <option value="">— none —</option>
      {dropOptions.map((strand) => <option key={strand.id} value={strand.id}>{strand.cable.code} · F{String(strand.number).padStart(2, "0")}</option>)}
    </select></td>
    <td><input className="text-input" aria-label={`Note for port ${number}`} disabled={!canManage} value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} /></td>
    <td className="port-actions">
      {canManage && dirty && <button className="text-action" disabled={busy} onClick={() => onSave(customerId || null, strandId || null, dropStrandId || null, note.trim() || null)}>Save</button>}
      {port?.customer && <button className="text-action" disabled={busy} onClick={() => onTrace(port.id)}><ScanSearch size={13} /> Trace</button>}
      {canManage && port && !port.customer && !port.strand && !port.dropStrand && <button className="text-action danger-action" disabled={busy} onClick={onDelete}>Delete</button>}
    </td>
  </tr>;
}

function SplitterOutputCustomerRow({ splitter, output, customers, canManage, busy, onSave }: {
  splitter: Splitter;
  output: Splitter["outputs"][number];
  customers: Customer[];
  canManage: boolean;
  busy: boolean;
  onSave: (customerId: string | null) => void;
}) {
  const [customerId, setCustomerId] = useState(output.customer?.id ?? "");
  const dirty = customerId !== (output.customer?.id ?? "");
  return <div className="splitter-output-row">
    <span className="splitter-output-label">{output.endpoint ? `Output ${output.number} → ${endpointLabel(output.endpoint)}` : `Port ${output.number}`}</span>
    {canManage && splitter.status !== "RETIRED" ? <>
      <select className="select-input compact" aria-label={`Customer for ${splitter.name} output ${output.number}`} disabled={busy} value={customerId} onChange={(event) => setCustomerId(event.target.value)}>
        <option value="">— no customer —</option>
        {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name} ({customer.accountRef})</option>)}
      </select>
      {dirty && <button className="text-action" disabled={busy} onClick={() => onSave(customerId || null)}>Save</button>}
    </> : <span className="subtle-note">{output.customer ? `${output.customer.name} (${output.customer.accountRef})` : "No customer recorded"}</span>}
  </div>;
}

function SplitterEditor({ splitter, disabled, onSave }: { splitter: Splitter; disabled: boolean; onSave: (input: { name: string; ratio: number }) => void }) {
  const [name, setName] = useState(splitter.name);
  const [ratio, setRatio] = useState(splitter.ratio);
  const dirty = name.trim() !== splitter.name || ratio !== splitter.ratio;
  return <div className="splitter-inline-editor">
    <input className="text-input" aria-label={`Name for ${splitter.name}`} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
    <select className="select-input compact" aria-label={`Ratio for ${splitter.name}`} value={ratio} onChange={(event) => setRatio(Number(event.target.value))}>
      {SPLITTER_RATIOS.map((value) => <option key={value} value={value}>1:{value}</option>)}
    </select>
    {dirty && <button className="text-action" disabled={disabled || !name.trim()} onClick={() => onSave({ name: name.trim(), ratio })}>Save</button>}
  </div>;
}

function CustomerManagementRow({ customer, busy, onSave, onDelete, onInvalid }: {
  customer: Customer;
  busy: boolean;
  onSave: (input: { accountRef: string; name: string; phone: string | null; address: string | null; latitude: number | null; longitude: number | null }) => Promise<boolean>;
  onDelete: () => void;
  onInvalid: (message: string) => void;
}) {
  const locationText = (value: Customer) => value.latitude !== null && value.longitude !== null ? `${value.latitude}, ${value.longitude}` : "";
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fields, setFields] = useState({
    accountRef: customer.accountRef,
    name: customer.name,
    phone: customer.phone ?? "",
    address: customer.address ?? "",
    location: locationText(customer),
  });
  useEffect(() => {
    setFields({
      accountRef: customer.accountRef,
      name: customer.name,
      phone: customer.phone ?? "",
      address: customer.address ?? "",
      location: locationText(customer),
    });
  }, [customer]);
  return <tr>
    <td>{editing ? <input className="text-input" aria-label="Account reference" value={fields.accountRef} maxLength={60} onChange={(event) => setFields((value) => ({ ...value, accountRef: event.target.value }))} /> : customer.accountRef}</td>
    <td>{editing ? <input className="text-input" aria-label="Customer name" value={fields.name} maxLength={160} onChange={(event) => setFields((value) => ({ ...value, name: event.target.value }))} /> : customer.name}</td>
    <td>{editing ? <input className="text-input" aria-label="Customer phone" value={fields.phone} maxLength={40} onChange={(event) => setFields((value) => ({ ...value, phone: event.target.value }))} /> : customer.phone ?? "—"}</td>
    <td>{editing ? <input className="text-input" aria-label="Customer address" value={fields.address} maxLength={300} onChange={(event) => setFields((value) => ({ ...value, address: event.target.value }))} /> : customer.address ?? "—"}</td>
    <td>{editing ? <input className="text-input" aria-label="Customer location" placeholder="lat, lng" value={fields.location} maxLength={60} onChange={(event) => setFields((value) => ({ ...value, location: event.target.value }))} /> : locationText(customer) || "—"}</td>
    <td className="customer-actions">
      {editing ? <>
        <button className="text-action" disabled={busy || saving} onClick={async (event) => {
          event.preventDefault();
          const locationInput = fields.location.trim();
          const coordinate = locationInput ? parseCoordinates(locationInput) : null;
          if (locationInput && !coordinate) { onInvalid("Enter the customer location as latitude, longitude, e.g. 6.6918, 3.5912."); return; }
          setSaving(true);
          try {
            const saved = await onSave({
              accountRef: fields.accountRef.trim(),
              name: fields.name.trim(),
              phone: fields.phone.trim() || null,
              address: fields.address.trim() || null,
              latitude: coordinate?.latitude ?? null,
              longitude: coordinate?.longitude ?? null,
            });
            if (saved) setEditing(false);
          } finally { setSaving(false); }
        }}>Save</button>
        <button className="text-action" disabled={busy || saving} onClick={() => { setFields({ accountRef: customer.accountRef, name: customer.name, phone: customer.phone ?? "", address: customer.address ?? "", location: locationText(customer) }); setEditing(false); }}>Cancel</button>
      </> : <>
        <button className="text-action" disabled={busy} onClick={() => setEditing(true)}>Edit</button>
        <button className="text-action danger-action" disabled={busy} onClick={onDelete}>Delete</button>
      </>}
    </td>
  </tr>;
}
