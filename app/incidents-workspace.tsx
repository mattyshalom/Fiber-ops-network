"use client";

import { incidentPlace, incidentRef } from "@/lib/incident-ref";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  ClipboardCheck,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";
import { IncidentOutageNotices } from "@/app/incident-outage-notices";
import type { NetworkAsset } from "@/app/map-canvas";
import {
  canHandleEngineeringIncidents,
  canHandleNocIncidents,
  canReportIncidents,
  canViewIncidentQueue,
  isAdminRole,
} from "@/lib/roles";

type IncidentStatus = "OPEN" | "ACKNOWLEDGED" | "IN_PROGRESS" | "AWAITING_CUSTOMER" | "RESOLVED" | "CLOSED";
type Team = "CUSTOMER_SUPPORT" | "NOC" | "ENGINEERING";
type IncidentSeverity = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
type IncidentCategory = "CABLE_DAMAGE" | "POWER_FAILURE" | "EQUIPMENT_FAILURE" | "SERVICE_OUTAGE" | "ACCESS_ISSUE" | "SAFETY" | "OTHER";
type CustomerOutcome = "PENDING" | "WORKING" | "STILL_DOWN" | "NO_RESPONSE";
type CommunicationChannel = "PHONE" | "EMAIL" | "SMS" | "WHATSAPP" | "IN_PERSON" | "OTHER";
type CommunicationDirection = "OUTBOUND" | "INBOUND";
type CommunicationOutcome = "ATTEMPTED" | "NO_ANSWER" | "LEFT_MESSAGE" | "REACHED" | "FOLLOW_UP_REQUESTED" | "SERVICE_CONFIRMED" | "SERVICE_STILL_DOWN";
type Person = {
  id: string;
  displayName: string;
  role: string;
  regionIds?: string[];
  popIds?: string[];
};
type Customer = { id: string; accountRef: string; name: string; phone: string | null; address?: string | null };
type IncidentCustomer = {
  customerId: string;
  status: CustomerOutcome;
  confirmationRound: number;
  contactNotes: string | null;
  contactedAt: string | null;
  customer: Customer;
  updatedBy: { id: string; displayName: string } | null;
};
type IncidentCommunication = {
  id: string;
  channel: CommunicationChannel;
  direction: CommunicationDirection;
  outcome: CommunicationOutcome;
  confirmationRound: number;
  notes: string | null;
  occurredAt: string;
  customer: { id: string; accountRef: string; name: string } | null;
  actor: { id: string; displayName: string } | null;
};
type Incident = {
  id: string;
  title: string;
  description: string;
  category: IncidentCategory;
  severity: IncidentSeverity;
  status: IncidentStatus;
  currentTeam: Team;
  resolutionNotes: string | null;
  /** Opened automatically from a monitoring alarm, and when its alarms all cleared (docs/p13 T3). */
  fromAlarm?: boolean;
  alarmsClearedAt?: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  confirmationRound: number;
  version: number;
  updatedAt: string;
  assignedToId: string | null;
  asset: { id: string; code: string; name: string; type: string; status: string } | null;
  device: { id: string; name: string } | null;
  reportedBy: Person | null;
  assignedTo: Person | null;
  previousNoc: Person | null;
  previousEngineer: Person | null;
  region: { id: string; name: string } | null;
  servingPop: { id: string; code: string; name: string } | null;
  customers: IncidentCustomer[];
  communications: IncidentCommunication[];
  sla: { tier: string; targetMinutes: number; elapsedMinutes: number; remainingMinutes: number; overdue: boolean } | null;
};
type Region = { id: string; name: string };
type Pop = { id: string; code: string; name: string; project: { regionId: string | null } | null };
type Props = {
  assets: NetworkAsset[];
  currentUserId: string;
  role: string;
  initialAssetId: string | null;
  initialIncidentId?: string | null;
};
type Action = "SEND_TO_NOC" | "DISPATCH_ENGINEER" | "CLAIM" | "ACKNOWLEDGE" | "START" | "UPDATE" | "NOC_RESOLVE" | "RESOLVE" | "ADD_CUSTOMERS" | "UPDATE_CUSTOMER" | "LOG_CONTACT";

const severities: { value: IncidentSeverity; label: string }[] = [
  { value: "LOW", label: "Low" },
  { value: "MEDIUM", label: "Medium" },
  { value: "HIGH", label: "High" },
  { value: "CRITICAL", label: "Critical" },
];
const categories: { value: IncidentCategory; label: string }[] = [
  { value: "CABLE_DAMAGE", label: "Cable damage" },
  { value: "POWER_FAILURE", label: "Power failure" },
  { value: "EQUIPMENT_FAILURE", label: "Equipment failure" },
  { value: "SERVICE_OUTAGE", label: "Service outage" },
  { value: "ACCESS_ISSUE", label: "Access issue" },
  { value: "SAFETY", label: "Safety" },
  { value: "OTHER", label: "Other" },
];
const statuses: IncidentStatus[] = ["OPEN", "ACKNOWLEDGED", "IN_PROGRESS", "AWAITING_CUSTOMER", "RESOLVED", "CLOSED"];
const outcomeOptions: { value: Exclude<CustomerOutcome, "PENDING">; label: string }[] = [
  { value: "WORKING", label: "Confirmed working" },
  { value: "STILL_DOWN", label: "Still down — reopen" },
  { value: "NO_RESPONSE", label: "No response" },
];
const communicationChannels: CommunicationChannel[] = ["PHONE", "EMAIL", "SMS", "WHATSAPP", "IN_PERSON", "OTHER"];
const communicationDirections: CommunicationDirection[] = ["OUTBOUND", "INBOUND"];
const contactAttemptOutcomes: { value: Exclude<CommunicationOutcome, "SERVICE_CONFIRMED" | "SERVICE_STILL_DOWN">; label: string }[] = [
  { value: "ATTEMPTED", label: "Attempted contact" },
  { value: "NO_ANSWER", label: "No answer" },
  { value: "LEFT_MESSAGE", label: "Left message" },
  { value: "REACHED", label: "Reached customer" },
  { value: "FOLLOW_UP_REQUESTED", label: "Follow-up requested" },
];
export function IncidentsWorkspace({ assets, currentUserId, role, initialAssetId, initialIncidentId }: Props) {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [users, setUsers] = useState<Person[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [regions, setRegions] = useState<Region[]>([]);
  const [pops, setPops] = useState<Pop[]>([]);
  const [devices, setDevices] = useState<Array<{ id: string; name: string }>>([]);
  const [deviceId, setDeviceId] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [severityFilter, setSeverityFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [assetId, setAssetId] = useState(initialAssetId ?? "");
  const [regionId, setRegionId] = useState("");
  const [servingPopId, setServingPopId] = useState("");
  const [affectedCustomerIds, setAffectedCustomerIds] = useState<string[]>([]);
  const [nocAssigneeId, setNocAssigneeId] = useState("");
  const [engineerAssigneeId, setEngineerAssigneeId] = useState("");
  const [customerAddIds, setCustomerAddIds] = useState<string[]>([]);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newCategory, setNewCategory] = useState<IncidentCategory>("OTHER");
  const [newSeverity, setNewSeverity] = useState<IncidentSeverity>("MEDIUM");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<IncidentCategory>("OTHER");
  const [severity, setSeverity] = useState<IncidentSeverity>("MEDIUM");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [customerDrafts, setCustomerDrafts] = useState<Record<string, { status: Exclude<CustomerOutcome, "PENDING"> | ""; channel: CommunicationChannel; direction: CommunicationDirection; notes: string }>>({});
  const [contactCustomerId, setContactCustomerId] = useState("");
  const [contactChannel, setContactChannel] = useState<CommunicationChannel>("PHONE");
  const [contactDirection, setContactDirection] = useState<CommunicationDirection>("OUTBOUND");
  const [contactOutcome, setContactOutcome] = useState<Exclude<CommunicationOutcome, "SERVICE_CONFIRMED" | "SERVICE_STILL_DOWN">>("NO_ANSWER");
  const [contactNotes, setContactNotes] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const admin = isAdminRole(role);
  const canReport = canReportIncidents(role);
  const selectedIncident = incidents.find((incident) => incident.id === selectedId) ?? null;
  const nocUsers = users.filter((user) => user.role === "NOC_ENGINEER");
  const engineerUsers = users.filter((user) => user.role === "ENGINEER");
  const eligibleEngineers = selectedIncident ? engineerUsers.filter((user) =>
    Boolean(selectedIncident.region && user.regionIds?.includes(selectedIncident.region.id))
    || Boolean(selectedIncident.servingPop && user.popIds?.includes(selectedIncident.servingPop.id))) : [];
  const visibleIncidents = useMemo(() => {
    const search = query.trim().toLowerCase();
    return incidents.filter((incident) => {
      const matchesStatus = statusFilter === "ALL" || incident.status === statusFilter;
      const matchesSeverity = severityFilter === "ALL" || incident.severity === severityFilter;
      const matchesQuery = !search || [
        incident.title,
        incident.description,
        incident.asset?.code ?? "",
        incident.asset?.name ?? "",
        incident.device?.name ?? "",
        incident.assignedTo?.displayName ?? "",
        incident.region?.name ?? "",
        ...incident.customers.map(({ customer }) => `${customer.accountRef} ${customer.name}`),
      ].some((value) => value.toLowerCase().includes(search));
      return matchesStatus && matchesSeverity && matchesQuery;
    });
  }, [incidents, query, severityFilter, statusFilter]);

  const loadCommunications = useCallback(async (incidentId: string) => {
    const response = await fetch(`/api/incidents/${incidentId}/communications`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Unable to load customer communication history.");
    return data.communications as IncidentCommunication[];
  }, []);

  const reload = useCallback(async () => {
    setError("");
    const response = await fetch("/api/incidents");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Unable to load incidents.");
    const nextSelectedId = data.incidents.some((incident: Incident) => incident.id === selectedId)
      ? selectedId
      : data.incidents[0]?.id ?? "";
    setIncidents(data.incidents);
    setUsers(data.users);
    setCustomers(data.customers);
    setRegions(data.regions);
    setPops(data.pops);
    setDevices(data.devices ?? []);
    setSelectedId(nextSelectedId);
    if (nextSelectedId) {
      const communications = await loadCommunications(nextSelectedId);
      setIncidents((current) => current.map((incident: Incident) => incident.id === nextSelectedId
        ? { ...incident, communications }
        : incident));
    }
  }, [loadCommunications, selectedId]);

  useEffect(() => {
    let active = true;
    fetch("/api/incidents").then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to load incidents.");
      if (!active) return;
      setIncidents(data.incidents);
      setUsers(data.users);
      setCustomers(data.customers);
      setRegions(data.regions);
      setPops(data.pops);
      setDevices(data.devices ?? []);
      setSelectedId(initialIncidentId && data.incidents.some((incident: Incident) => incident.id === initialIncidentId)
        ? initialIncidentId
        : data.incidents[0]?.id ?? "");
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load incidents.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
    // The initial ticket is only honoured on first load; later reloads keep the current selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    loadCommunications(selectedId).then((communications) => {
      if (active) {
        setIncidents((current) => current.map((incident) => incident.id === selectedId
          ? { ...incident, communications }
          : incident));
      }
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load customer communication history.");
    });
    return () => { active = false; };
  }, [loadCommunications, selectedId]);

  useEffect(() => setAssetId(initialAssetId ?? ""), [initialAssetId]);

  useEffect(() => {
    if (!selectedIncident) {
      setTitle("");
      setDescription("");
      setCategory("OTHER");
      setSeverity("MEDIUM");
      setResolutionNotes("");
      setCustomerDrafts({});
      setContactCustomerId("");
      setContactNotes("");
      return;
    }
    setTitle(selectedIncident.title);
    setDescription(selectedIncident.description);
    setCategory(selectedIncident.category);
    setSeverity(selectedIncident.severity);
    setResolutionNotes("");
    setCustomerDrafts(Object.fromEntries(selectedIncident.customers.map((link) => [link.customerId, {
      status: link.status === "PENDING" ? "" : link.status,
      channel: "PHONE",
      direction: "OUTBOUND",
      notes: link.contactNotes ?? "",
    }])));
    setContactCustomerId("");
    setContactNotes("");
    setCustomerAddIds([]);
    setNocAssigneeId(selectedIncident.previousNoc?.id ?? "");
    setEngineerAssigneeId(selectedIncident.previousEngineer?.id ?? "");
  }, [selectedIncident]);

  function toggleSelection(current: string[], id: string) {
    return current.includes(id) ? current.filter((value) => value !== id) : [...current, id];
  }

  async function reportIncident(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/incidents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assetId: assetId || null,
          deviceId: deviceId || null,
          regionId: regionId || null,
          servingPopId: servingPopId || null,
          customerIds: affectedCustomerIds,
          title: newTitle,
          description: newDescription,
          category: newCategory,
          severity: newSeverity,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to report incident.");
      setNotice("Incident opened in the Customer Support queue.");
      await reload();
      setSelectedId(data.id);
      setAssetId(initialAssetId ?? "");
      setDeviceId("");
      setRegionId("");
      setServingPopId("");
      setAffectedCustomerIds([]);
      setNewTitle("");
      setNewDescription("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to report incident.");
    } finally {
      setSaving(false);
    }
  }

  async function updateIncident(action: Action, fields: Record<string, string | string[] | null> = {}) {
    if (!selectedIncident) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/incidents/${selectedIncident.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, version: selectedIncident.version, ...fields }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to update incident.");
      await reload();
      setNotice(actionNotice(action, data));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update incident.");
    } finally {
      setSaving(false);
    }
  }

  const regionPops = pops.filter((pop) => !regionId || !pop.project?.regionId || pop.project.regionId === regionId);
  const canSupportActions = canReport && selectedIncident?.currentTeam === "CUSTOMER_SUPPORT";
  const canNocActions = canHandleNocIncidents(role) && selectedIncident?.currentTeam === "NOC"
    && (admin || !selectedIncident.assignedToId || selectedIncident.assignedToId === currentUserId);
  const canEngineerActions = canHandleEngineeringIncidents(role) && selectedIncident?.currentTeam === "ENGINEERING"
    && (admin || selectedIncident.assignedToId === currentUserId);
  const canEditDetails = Boolean(canSupportActions && selectedIncident
    && (selectedIncident.status === "OPEN" || selectedIncident.status === "AWAITING_CUSTOMER"));
  const activeCustomerIds = new Set(selectedIncident?.customers.map(({ customerId }) => customerId) ?? []);
  const addableCustomers = customers.filter(({ id }) => !activeCustomerIds.has(id));

  return <div className="incidents-page">
    <div className="section-heading">
      <div><span className="eyebrow">NETWORK OPERATIONS</span><h1>Incidents & maintenance</h1><p>Support coordinates customer reports, NOC dispatch and engineering resolution.</p></div>
      <button type="button" className="soft-button" onClick={() => {
        setLoading(true);
        reload().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to refresh incident data.")).finally(() => setLoading(false));
      }} disabled={loading}><RefreshCw size={14} /> Refresh</button>
    </div>

    {error && <div className="error-banner incident-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {notice && <div className="incident-notice" role="status"><Check size={15} />{notice}</div>}

    {canReport && <form className="incident-create-panel panel" onSubmit={reportIncident}>
      <div className="incident-panel-title"><AlertTriangle size={16} /><div><strong>Open a customer incident</strong><span>Support starts the ticket, selects its service region and records the affected customers.</span></div></div>
      <div className="incident-create-fields">
        {assets.length > 0 && <label><span className="field-label">Network asset{devices.length || customers.length ? " (or a device / customers)" : ""}</span><select className="select-input" value={assetId} onChange={(event) => setAssetId(event.target.value)} disabled={saving}><option value="">{devices.length || customers.length ? "No map location" : "Select an asset"}</option>{assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.code} · {asset.name}</option>)}</select></label>}
        {devices.length > 0 && <label><span className="field-label">Monitored device (optional)</span><select className="select-input" value={deviceId} onChange={(event) => setDeviceId(event.target.value)} disabled={saving}><option value="">None</option>{devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
        {regions.length > 0 && <label><span className="field-label">Service region</span><select className="select-input" value={regionId} onChange={(event) => { setRegionId(event.target.value); setServingPopId(""); }} required disabled={saving}><option value="">Select region</option>{regions.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}</select></label>}
        {regions.length > 0 && <label><span className="field-label">Serving PoP (optional)</span><select className="select-input" value={servingPopId} onChange={(event) => setServingPopId(event.target.value)} disabled={saving || !regionId}><option value="">Not specified</option>{regionPops.map((pop) => <option key={pop.id} value={pop.id}>{pop.code} · {pop.name}</option>)}</select></label>}
        <label><span className="field-label">Incident title</span><input className="text-input" value={newTitle} onChange={(event) => setNewTitle(event.target.value)} placeholder="e.g. Damaged feeder cable" minLength={3} maxLength={160} required disabled={saving} /></label>
        <label><span className="field-label">Category</span><select className="select-input" value={newCategory} onChange={(event) => setNewCategory(event.target.value as IncidentCategory)} disabled={saving}>{categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <label><span className="field-label">Severity</span><select className="select-input" value={newSeverity} onChange={(event) => setNewSeverity(event.target.value as IncidentSeverity)} disabled={saving}>{severities.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <label className="incident-create-description"><span className="field-label">Description</span><textarea className="text-input incident-textarea" value={newDescription} onChange={(event) => setNewDescription(event.target.value)} placeholder="Describe the fault, location and service impact." minLength={5} maxLength={5000} required disabled={saving} /></label>
        <fieldset className="incident-customer-picker">
          <legend className="field-label">Affected customers <span>(optional)</span></legend>
          {customers.length ? <div className="incident-customer-options">{customers.map((customer) => <label key={customer.id} className="incident-customer-option">
            <input type="checkbox" checked={affectedCustomerIds.includes(customer.id)} onChange={() => setAffectedCustomerIds((current) => toggleSelection(current, customer.id))} disabled={saving} />
            <span><strong>{customer.accountRef} · {customer.name}</strong><small>{customer.phone || "No phone recorded"}</small></span>
          </label>)}</div> : <p className="incident-muted">No active customer records are available yet.</p>}
        </fieldset>
        <button className="primary-button incident-create-submit" type="submit" disabled={saving || (!assetId && !deviceId && !affectedCustomerIds.length) || (regions.length > 0 && !regionId)} title={!assetId && !deviceId && !affectedCustomerIds.length ? "Choose an asset, a device or affected customers." : undefined}>{saving ? "Opening…" : "Open incident"}</button>
      </div>
    </form>}

    <div className="incident-workspace-grid">
      <section className="incident-list-panel panel">
        <div className="incident-list-heading"><div><strong>Incident queue</strong><span>{incidents.length} visible</span></div><input className="text-input incident-search" aria-label="Search incidents" placeholder="Search incidents…" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
        <div className="incident-filters">
          <select className="select-input compact" aria-label="Filter incidents by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="ALL">All statuses</option>{statuses.map((status) => <option key={status} value={status}>{humanize(status)}</option>)}</select>
          <select className="select-input compact" aria-label="Filter incidents by severity" value={severityFilter} onChange={(event) => setSeverityFilter(event.target.value)}><option value="ALL">All severities</option>{severities.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
        </div>
        {loading ? <div className="empty-state"><LoaderCircle size={17} className="spin" /> Loading incidents…</div> : visibleIncidents.length === 0 ? <div className="empty-state">{incidents.length ? "No incidents match these filters." : "No incidents in this team queue."}</div> : <ul className="incident-list">
          {visibleIncidents.map((incident) => <li key={incident.id}>
            <button type="button" className={`incident-list-item ${incident.id === selectedId ? "selected" : ""}`} onClick={() => setSelectedId(incident.id)}>
              <span className={`incident-severity severity-${incident.severity.toLowerCase()}`}>{humanize(incident.severity)}</span>
              <strong>{incidentRef(incident)} · {incident.title}</strong>
              <span>{incidentPlace(incident)} · {incident.region?.name ?? "Region not set"}</span>
              <small><span className={`incident-status status-${incident.status.toLowerCase()}`}>{humanize(incident.status)}</span> · {humanize(incident.currentTeam)} · {formatDate(incident.updatedAt)}{incident.sla?.overdue && <span className="incident-sla-badge">SLA overdue</span>}{incident.fromAlarm && <span className="incident-auto-badge" title="Opened automatically by network monitoring">Auto</span>}</small>
            </button>
          </li>)}
        </ul>}
      </section>

      <section className="incident-detail-panel panel">
        {!selectedIncident ? <div className="empty-state incident-empty"><Wrench size={22} />Select a ticket to review its current team, work history and customer confirmations.</div> : <>
          <div className="incident-detail-heading">
            <div><span className="eyebrow">{selectedIncident.asset ? `${selectedIncident.asset.type} · ${selectedIncident.asset.code}` : selectedIncident.device ? `DEVICE · ${selectedIncident.device.name}` : "CUSTOMER"} · {humanize(selectedIncident.category)}</span><h2>{selectedIncident.title}</h2><p>{incidentPlace(selectedIncident)} · {selectedIncident.region?.name ?? "Region not set"}{selectedIncident.servingPop ? ` · ${selectedIncident.servingPop.code}` : ""}</p></div>
            <div className="incident-detail-badges"><span className={`incident-severity severity-${selectedIncident.severity.toLowerCase()}`}>{humanize(selectedIncident.severity)}</span><span className={`incident-status status-${selectedIncident.status.toLowerCase()}`}>{humanize(selectedIncident.status)}</span></div>
          </div>
          {selectedIncident.fromAlarm && <p className="incident-notice" role="status">{selectedIncident.alarmsClearedAt
            ? `Opened automatically by network monitoring. Its alarms cleared at ${formatDate(selectedIncident.alarmsClearedAt)}: confirm with the affected customers, then resolve it.`
            : "Opened automatically by network monitoring; its alarm is still active. Customer messages started off for this incident."}</p>}
          <div className="incident-description"><span className="field-label">Incident description</span><p>{selectedIncident.description}</p></div>
          <div className="incident-routing-summary">
            <span><strong>Current owner</strong>{humanize(selectedIncident.currentTeam)}</span>
            <span><strong>Assigned to</strong>{selectedIncident.assignedTo?.displayName ?? "Team queue"}</span>
            <span><strong>Reported by</strong>{selectedIncident.reportedBy?.displayName ?? "Unknown"}</span>
          </div>

          {canEditDetails && <div className="incident-edit-panel">
            <div className="incident-edit-grid">
              <label><span className="field-label">Title</span><input className="text-input" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} disabled={saving} /></label>
              <label><span className="field-label">Category</span><select className="select-input" value={category} onChange={(event) => setCategory(event.target.value as IncidentCategory)} disabled={saving}>{categories.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
              <label><span className="field-label">Severity</span><select className="select-input" value={severity} onChange={(event) => setSeverity(event.target.value as IncidentSeverity)} disabled={saving}>{severities.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
              <label className="incident-edit-description"><span className="field-label">Description</span><textarea className="text-input incident-textarea" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={5000} disabled={saving} /></label>
              <button type="button" className="soft-button" onClick={() => updateIncident("UPDATE", { title, description, category, severity })} disabled={saving}>{saving ? "Saving…" : "Save details"}</button>
            </div>
          </div>}

          {canSupportActions && selectedIncident.status === "OPEN" && <div className="incident-workflow-card">
            <div className="incident-workflow-title"><Users size={15} /><div><strong>Send to NOC</strong><span>Support hands the reported issue to an available Network Operations Centre user.</span></div></div>
            <div className="incident-handoff-controls">
              <select className="select-input" value={nocAssigneeId} onChange={(event) => setNocAssigneeId(event.target.value)} disabled={saving}><option value="">Select NOC responder</option>{nocUsers.map((user) => <option key={user.id} value={user.id}>{user.displayName}</option>)}</select>
              <button type="button" className="primary-button" onClick={() => updateIncident("SEND_TO_NOC", { assignedToId: nocAssigneeId })} disabled={saving || !nocAssigneeId}>Send to NOC</button>
            </div>
          </div>}

          {canNocActions && selectedIncident.status === "OPEN" && <div className="incident-workflow-card">
            <div className="incident-workflow-title"><ShieldCheck size={15} /><div><strong>NOC review</strong><span>Dispatch an engineer covered for this incident’s region or serving PoP, or resolve remotely.</span></div></div>
            <div className="incident-handoff-controls">
              <select className="select-input" value={engineerAssigneeId} onChange={(event) => setEngineerAssigneeId(event.target.value)} disabled={saving}><option value="">Select covered Engineer</option>{eligibleEngineers.map((user) => <option key={user.id} value={user.id}>{user.displayName} · {coverageSummary(user, selectedIncident)}</option>)}</select>
              <button type="button" className="primary-button" onClick={() => updateIncident("DISPATCH_ENGINEER", { assignedToId: engineerAssigneeId })} disabled={saving || !engineerAssigneeId}>Dispatch Engineer</button>
            </div>
            {!eligibleEngineers.length && <p className="incident-warning">No Engineer is configured for this region or PoP. Ask an administrator to update routing coverage.</p>}
            <label className="incident-resolution-field"><span className="field-label">NOC resolution notes</span><textarea className="text-input incident-textarea" value={resolutionNotes} onChange={(event) => setResolutionNotes(event.target.value)} maxLength={5000} placeholder="Describe the remote fix or verification." disabled={saving} /></label>
            <button type="button" className="soft-button" onClick={() => updateIncident("NOC_RESOLVE", { resolutionNotes: resolutionNotes.trim() })} disabled={saving || resolutionNotes.trim().length < 3}>Resolve at NOC and return to Support</button>
          </div>}

          {canEngineerActions && (selectedIncident.status === "OPEN" || selectedIncident.status === "ACKNOWLEDGED" || selectedIncident.status === "IN_PROGRESS") && <div className="incident-workflow-card">
            <div className="incident-workflow-title"><Wrench size={15} /><div><strong>Engineering work</strong><span>Acknowledge receipt, start work, then resolve to return this ticket to Customer Support.</span></div></div>
            <div className="incident-engineer-actions">
              {selectedIncident.status === "OPEN" && <button type="button" className="primary-button" onClick={() => updateIncident("ACKNOWLEDGE")} disabled={saving}>Acknowledge receipt</button>}
              {selectedIncident.status === "ACKNOWLEDGED" && <button type="button" className="primary-button" onClick={() => updateIncident("START")} disabled={saving}>Start work</button>}
              {selectedIncident.status === "IN_PROGRESS" && <>
                <label className="incident-resolution-field"><span className="field-label">Resolution notes</span><textarea className="text-input incident-textarea" value={resolutionNotes} onChange={(event) => setResolutionNotes(event.target.value)} minLength={3} maxLength={5000} placeholder="Describe the repair and verification completed." disabled={saving} /></label>
                <button type="button" className="primary-button" onClick={() => updateIncident("RESOLVE", { resolutionNotes: resolutionNotes.trim() })} disabled={saving || resolutionNotes.trim().length < 3}>Resolve and return to Support</button>
              </>}
            </div>
          </div>}

          {canSupportActions && (selectedIncident.status === "OPEN" || selectedIncident.status === "AWAITING_CUSTOMER") && <div className="incident-workflow-card incident-contact-log">
            <div className="incident-workflow-title"><ClipboardCheck size={15} /><div><strong>Log customer contact</strong><span>Record each call, message or other customer interaction in the ticket history.</span></div></div>
            <div className="incident-contact-fields">
              <label><span className="field-label">Customer</span><select className="select-input" value={contactCustomerId} onChange={(event) => setContactCustomerId(event.target.value)} disabled={saving}>
                <option value="">General incident contact</option>{selectedIncident.customers.map(({ customer }) => <option key={customer.id} value={customer.id}>{customer.accountRef} · {customer.name}</option>)}
              </select></label>
              <label><span className="field-label">Channel</span><select className="select-input" value={contactChannel} onChange={(event) => setContactChannel(event.target.value as CommunicationChannel)} disabled={saving}>{communicationChannels.map((channel) => <option key={channel} value={channel}>{humanize(channel)}</option>)}</select></label>
              <label><span className="field-label">Direction</span><select className="select-input" value={contactDirection} onChange={(event) => setContactDirection(event.target.value as CommunicationDirection)} disabled={saving}>{communicationDirections.map((direction) => <option key={direction} value={direction}>{humanize(direction)}</option>)}</select></label>
              <label><span className="field-label">Outcome</span><select className="select-input" value={contactOutcome} onChange={(event) => setContactOutcome(event.target.value as typeof contactOutcome)} disabled={saving}>{contactAttemptOutcomes.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
              <label className="incident-contact-notes"><span className="field-label">Notes <span>(optional)</span></span><input className="text-input" value={contactNotes} onChange={(event) => setContactNotes(event.target.value)} maxLength={1000} placeholder="Briefly summarize the interaction" disabled={saving} /></label>
              <button type="button" className="soft-button" onClick={() => updateIncident("LOG_CONTACT", { customerId: contactCustomerId || null, channel: contactChannel, direction: contactDirection, outcome: contactOutcome, notes: contactNotes.trim() || null })} disabled={saving}>{saving ? "Saving…" : "Log contact"}</button>
            </div>
          </div>}

          {canSupportActions && selectedIncident.status === "AWAITING_CUSTOMER" && <div className="incident-workflow-card incident-customer-confirmation">
            <div className="incident-workflow-title"><ClipboardCheck size={15} /><div><strong>Customer confirmation · round {selectedIncident.confirmationRound}</strong><span>Record each affected customer’s outcome. The incident closes only after every customer confirms service is working.</span></div></div>
            {selectedIncident.customers.length ? <div className="incident-customer-list">{selectedIncident.customers.map((link) => {
              const draft = customerDrafts[link.customerId] ?? { status: "", channel: "PHONE" as CommunicationChannel, direction: "OUTBOUND" as CommunicationDirection, notes: link.contactNotes ?? "" };
              return <div className="incident-customer-card" key={link.customerId}>
                <div className="incident-customer-contact"><strong>{link.customer.accountRef} · {link.customer.name}</strong><span>{link.customer.phone || "No phone recorded"}{link.customer.address ? ` · ${link.customer.address}` : ""}</span><small>{link.status === "PENDING" ? "Awaiting contact" : `${humanize(link.status)} · ${link.updatedBy?.displayName ?? "Support"} · ${formatDate(link.contactedAt ?? "")}`}</small></div>
                <div className="incident-customer-result">
                  <select className="select-input" aria-label={`Contact channel for ${link.customer.name}`} value={draft.channel} onChange={(event) => setCustomerDrafts((current) => ({ ...current, [link.customerId]: { ...draft, channel: event.target.value as CommunicationChannel } }))} disabled={saving}>
                    {communicationChannels.map((channel) => <option key={channel} value={channel}>{humanize(channel)}</option>)}
                  </select>
                  <select className="select-input" aria-label={`Contact direction for ${link.customer.name}`} value={draft.direction} onChange={(event) => setCustomerDrafts((current) => ({ ...current, [link.customerId]: { ...draft, direction: event.target.value as CommunicationDirection } }))} disabled={saving}>
                    {communicationDirections.map((direction) => <option key={direction} value={direction}>{humanize(direction)}</option>)}
                  </select>
                  <select className="select-input" aria-label={`Contact outcome for ${link.customer.name}`} value={draft.status} onChange={(event) => setCustomerDrafts((current) => ({ ...current, [link.customerId]: { ...draft, status: event.target.value as typeof draft.status } }))} disabled={saving}>
                    <option value="">Select contact outcome</option>{outcomeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                  <input className="text-input" aria-label={`Contact notes for ${link.customer.name}`} value={draft.notes} onChange={(event) => setCustomerDrafts((current) => ({ ...current, [link.customerId]: { ...draft, notes: event.target.value } }))} placeholder="Call notes (optional)" maxLength={1000} disabled={saving} />
                  <button type="button" className="soft-button" onClick={() => updateIncident("UPDATE_CUSTOMER", { customerId: link.customerId, status: draft.status, channel: draft.channel, direction: draft.direction, contactNotes: draft.notes })} disabled={saving || !draft.status}>Save outcome</button>
                </div>
              </div>;
            })}</div> : <p className="incident-warning">Add at least one affected customer before collecting confirmation or closing this ticket.</p>}
          </div>}

          {canSupportActions && (selectedIncident.status === "OPEN" || selectedIncident.status === "AWAITING_CUSTOMER") && addableCustomers.length > 0 && <div className="incident-add-customers">
            <label><span className="field-label">Add affected customers</span><select className="select-input" multiple value={customerAddIds} onChange={(event) => setCustomerAddIds(Array.from(event.currentTarget.selectedOptions, (option) => option.value))} disabled={saving}>
              {addableCustomers.map((customer) => <option key={customer.id} value={customer.id}>{customer.accountRef} · {customer.name}</option>)}
            </select></label>
            <button type="button" className="soft-button" onClick={() => updateIncident("ADD_CUSTOMERS", { customerIds: customerAddIds })} disabled={saving || !customerAddIds.length}>Add selected customers</button>
          </div>}

          {selectedIncident.resolutionNotes && <div className="incident-description"><span className="field-label">Latest resolution notes</span><p>{selectedIncident.resolutionNotes}</p></div>}
          <div className="incident-timeline"><span><strong>Last updated</strong>{formatDate(selectedIncident.updatedAt)}</span><span><strong>Confirmation cycle</strong>{selectedIncident.confirmationRound}</span><span><strong>Previous Engineer</strong>{selectedIncident.previousEngineer?.displayName ?? "None"}</span></div>
          <IncidentOutageNotices incidentId={selectedIncident.id} customerCount={selectedIncident.customers.length} refreshKey={`${selectedIncident.status}:${selectedIncident.customers.length}`} />
          <div className="incident-communication-timeline">
            <div className="incident-communication-heading"><strong>Customer communication history</strong><span>{selectedIncident.communications.length ? `${selectedIncident.communications.length}${selectedIncident.communications.length === 50 ? "+" : ""} recorded` : "No customer interactions recorded yet"}</span></div>
            {selectedIncident.communications.length > 0 && <ol>{selectedIncident.communications.map((entry) => <li key={entry.id}>
              <div className="incident-communication-meta"><strong>{entry.customer ? `${entry.customer.accountRef} · ${entry.customer.name}` : "General incident contact"}</strong><span>Round {entry.confirmationRound} · {humanize(entry.direction)} · {humanize(entry.channel)} · {humanize(entry.outcome)}</span></div>
              <small>{entry.actor?.displayName ?? "Former user"} · {formatDate(entry.occurredAt)}</small>
              {entry.notes && <p>{entry.notes}</p>}
            </li>)}</ol>}
          </div>
        </>}
      </section>
    </div>

    {!canViewIncidentQueue(role) && <div className="empty-state">Your account does not have access to an incident team queue.</div>}
  </div>;
}

function humanize(value: string) {
  return value.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDate(value: string) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not recorded" : date.toLocaleString();
}

function coverageSummary(user: Person, incident: Incident) {
  const coversRegion = Boolean(incident.region && user.regionIds?.includes(incident.region.id));
  const coversPop = Boolean(incident.servingPop && user.popIds?.includes(incident.servingPop.id));
  return [coversRegion && "region", coversPop && "PoP"].filter(Boolean).join(" + ");
}

function actionNotice(action: Action, incident?: Incident) {
  if (action === "SEND_TO_NOC") return "Ticket handed to NOC.";
  if (action === "DISPATCH_ENGINEER") return "Ticket dispatched to the covered Engineer.";
  if (action === "ACKNOWLEDGE") return "Receipt acknowledged.";
  if (action === "START") return "Engineering work started.";
  if (action === "NOC_RESOLVE" || action === "RESOLVE") return "Resolution sent to Customer Support for confirmation.";
  if (action === "LOG_CONTACT") return "Customer contact added to the incident timeline.";
  if (action === "UPDATE_CUSTOMER") {
    if (incident?.status === "CLOSED") return "All affected customers confirmed service is working. Ticket closed.";
    if (incident?.currentTeam === "ENGINEERING" || incident?.currentTeam === "NOC") return "Customer reported the fault is still active. Ticket reopened and routed back.";
    return "Customer contact outcome saved.";
  }
  if (action === "ADD_CUSTOMERS") return "Affected customers added.";
  return "Incident details updated.";
}
