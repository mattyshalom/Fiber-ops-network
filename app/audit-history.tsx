"use client";

import { FINANCE_AUDIT_ACTIONS } from "@/lib/audit-finance";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { History, LoaderCircle, Search } from "lucide-react";

type AuditEvent = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  details: unknown;
  createdAt: string;
  actor: { displayName: string } | null;
};
type AuditPage = { events: AuditEvent[]; nextCursor: string | null };
type AuditFilters = { q: string; entityType: string; action: string; scope?: "finance" };

const entityTypes = [
  ["", "All record types"],
  ["Asset", "Network assets"],
  ["Customer", "Customers"],
  ["FiberEndpoint", "Strand ends"],
  ["FiberConnection", "Splice records"],
  ["OpticalSplitter", "Splitters"],
  ["FatPort", "FAT ports"],
  ["LegacyImport", "Imports"],
  ["AssetSurvey", "Asset surveys"],
  ["Incident", "Incidents"],
  ["User", "Users"],
];
const actions = [
  ["", "All actions"],
  ["ASSET_CREATED", "Asset created"],
  ["ASSET_UPDATED", "Asset updated"],
  ["ASSET_DELETED", "Asset deleted"],
  ["CUSTOMER_CREATED", "Customer created"],
  ["CUSTOMER_UPDATED", "Customer updated"],
  ["CUSTOMER_DELETED", "Customer deleted"],
  ["STRAND_END_LOCATED", "Strand end location changed"],
  ["SPLICE_PROPOSED", "Splice proposed"],
  ["SPLICE_UPDATED", "Splice updated"],
  ["SPLICE_COMMISSIONED", "Splice commissioned"],
  ["SPLICE_RETIRED", "Splice retired"],
  ["SPLICE_DELETED", "Splice deleted"],
  ["SPLITTER_PROPOSED", "Splitter proposed"],
  ["SPLITTER_UPDATED", "Splitter updated"],
  ["SPLITTER_COMMISSIONED", "Splitter commissioned"],
  ["SPLITTER_RETIRED", "Splitter retired"],
  ["SPLITTER_DELETED", "Splitter deleted"],
  ["FAT_PORT_ASSIGNED", "FAT port updated"],
  ["FAT_PORT_DELETED", "FAT port deleted"],
  ["SURVEY_CREATED", "Survey assigned"],
  ["SURVEY_STARTED", "Survey started"],
  ["SURVEY_UPDATED", "Survey updated"],
  ["SURVEY_SUBMITTED", "Survey submitted"],
  ["SURVEY_VERIFIED", "Survey verified"],
  ["SURVEY_NEEDS_ATTENTION", "Survey returned for attention"],
  ["INCIDENT_REPORTED", "Incident reported"],
  ["INCIDENT_ASSIGNED", "Legacy incident assignment updated"],
  ["INCIDENT_SENT_TO_NOC", "Incident sent to NOC"],
  ["INCIDENT_SENT_TO_ENGINEERING", "Incident sent to Engineering"],
  ["INCIDENT_ACKNOWLEDGED", "Incident acknowledged"],
  ["INCIDENT_STARTED", "Incident work started"],
  ["INCIDENT_UPDATED", "Incident details updated"],
  ["INCIDENT_RESOLVED", "Legacy incident resolved"],
  ["INCIDENT_CLOSED", "Legacy incident closed"],
  ["INCIDENT_ENGINEER_RESOLVED", "Engineer resolved incident"],
  ["INCIDENT_NOC_RESOLVED", "NOC resolved incident"],
  ["INCIDENT_CUSTOMERS_ADDED", "Incident customers added"],
  ["INCIDENT_CUSTOMER_CONFIRMED", "Customer outcome recorded"],
  ["INCIDENT_CLOSED_BY_CUSTOMER_CONFIRMATION", "Incident closed after confirmation"],
  ["INCIDENT_REOPENED", "Incident reopened"],
  ["INCIDENT_ROUTING_UPDATED", "Incident team routing updated"],
];

export function AuditHistoryWorkspace({ finance = false }: { finance?: boolean }) {
  const [query, setQuery] = useState("");
  const [entityType, setEntityType] = useState("");
  const [action, setAction] = useState("");
  const [filters, setFilters] = useState<AuditFilters>({ q: "", entityType: "", action: "", ...(finance ? { scope: "finance" as const } : {}) });
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    fetchAuditPage(filters).then((page) => {
      if (!active) return;
      setEvents(page.events);
      setNextCursor(page.nextCursor);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load audit history.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [filters]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({ q: query.trim(), entityType: finance ? "" : entityType, action, ...(finance ? { scope: "finance" as const } : {}) });
  }

  function clearFilters() {
    setQuery("");
    setEntityType("");
    setAction("");
    setFilters({ q: "", entityType: "", action: "", ...(finance ? { scope: "finance" as const } : {}) });
  }

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const page = await fetchAuditPage(filters, nextCursor);
      setEvents((current) => [...current, ...page.events]);
      setNextCursor(page.nextCursor);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load older audit history.");
    } finally {
      setLoadingMore(false);
    }
  }, [filters, loadingMore, nextCursor]);

  return <div className="audit-page">
    <div className="section-heading">
      {finance
        ? <div><span className="eyebrow">FINANCE RECORD</span><h1>Financial audit trail</h1><p>Read-only history of every change that touches money: payments, refunds, adjustments, charges, discounts, day closes, prices and billing settings, with who made it.</p></div>
        : <div><span className="eyebrow">ORGANIZATION RECORD</span><h1>Audit history</h1><p>Read-only history of changes across network assets, customers and fiber records.</p></div>}
    </div>
    <form className="audit-filters" onSubmit={submitSearch}>
      <label className="audit-search"><Search size={15} /><input aria-label="Search audit history" placeholder="Search names, IDs, actions or users" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {!finance && <select className="select-input compact" aria-label="Filter by record type" value={entityType} onChange={(event) => setEntityType(event.target.value)}>
        {entityTypes.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>}
      <select className="select-input compact" aria-label="Filter by action" value={action} onChange={(event) => setAction(event.target.value)}>
        {(finance ? [["", "All money actions"] as const, ...FINANCE_AUDIT_ACTIONS] : actions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <button className="primary-button" type="submit"><Search size={14} /> Search</button>
      <button className="soft-button" type="button" onClick={clearFilters}>Clear</button>
    </form>
    {error && <div className="error-banner audit-error" role="alert">{error}</div>}
    <section className="panel audit-panel" aria-label="Audit events">
      <div className="audit-panel-heading"><span><History size={16} /> Activity</span><small>Organization-scoped · Read-only</small></div>
      {loading ? <div className="empty-state"><LoaderCircle size={18} className="spin" /> Loading audit history…</div> :
        <AuditEventList events={events} emptyText="No history matches these filters." />}
      {nextCursor && <button className="soft-button audit-load-more" type="button" disabled={loadingMore} onClick={loadMore}>{loadingMore ? <LoaderCircle size={14} className="spin" /> : null}{loadingMore ? "Loading…" : "Load older activity"}</button>}
    </section>
  </div>;
}

export function AssetAuditHistory({ assetId }: { assetId: string }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError("");
    fetchAuditPage({ q: "", entityType: "Asset", action: "", entityId: assetId }, null, 15).then((page) => {
      if (!active) return;
      setEvents(page.events);
      setNextCursor(page.nextCursor);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load asset history.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [assetId, open]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoading(true);
    setError("");
    try {
      const page = await fetchAuditPage({ q: "", entityType: "Asset", action: "", entityId: assetId }, nextCursor, 15);
      setEvents((current) => [...current, ...page.events]);
      setNextCursor(page.nextCursor);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not load older asset history.");
    } finally {
      setLoading(false);
    }
  }

  return <section className="asset-audit">
    <button className="soft-button full-button" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
      <History size={14} /> {open ? "Hide asset history" : "View asset history"}
    </button>
    {open && <div className="asset-audit-content">
      {error && <div className="form-error" role="alert">{error}</div>}
      {loading && events.length === 0 ? <div className="empty-state"><LoaderCircle size={16} className="spin" /> Loading history…</div> :
        <AuditEventList events={events} emptyText="No history recorded for this asset yet." />}
      {nextCursor && <button className="text-action" type="button" disabled={loading} onClick={loadMore}>Load older history</button>}
    </div>}
  </section>;
}

function AuditEventList({ events, emptyText }: { events: AuditEvent[]; emptyText: string }) {
  if (events.length === 0) return <div className="empty-state">{emptyText}</div>;
  return <ol className="audit-event-list">
    {events.map((event) => {
      const details = asRecord(event.details);
      const label = eventLabel(event, details);
      const changes = asRecord(details.changes);
      const changeText = Object.entries(changes).map(([key, value]) => {
        const change = asRecord(value);
        return `${humanize(key)}: ${displayValue(change.from)} → ${displayValue(change.to)}`;
      });
      return <li className="audit-event" key={event.id}>
        <div className="audit-event-icon"><History size={14} /></div>
        <div className="audit-event-body">
          <div className="audit-event-title"><strong>{humanize(event.action)}</strong><span>{label}</span></div>
          {changeText.length > 0 && <p>{changeText.join(" · ")}</p>}
          <small>{event.actor?.displayName ?? "Former user"} · {formatDate(event.createdAt)}</small>
        </div>
      </li>;
    })}
  </ol>;
}

async function fetchAuditPage(filters: AuditFilters & { entityId?: string }, cursor: string | null = null, take = 30): Promise<AuditPage> {
  const params = new URLSearchParams({ take: String(take) });
  if (filters.q) params.set("q", filters.q);
  if (filters.entityType) params.set("entityType", filters.entityType);
  if (filters.action) params.set("action", filters.action);
  if (filters.scope) params.set("scope", filters.scope);
  if (filters.entityId) params.set("entityId", filters.entityId);
  if (cursor) params.set("cursor", cursor);
  const response = await fetch(`/api/audit?${params.toString()}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Could not load audit history.");
  return data;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function eventLabel(event: AuditEvent, details: Record<string, unknown>): string {
  if (typeof details.label === "string") return details.label;
  const code = typeof details.code === "string" ? details.code : "";
  const accountRef = typeof details.accountRef === "string" ? details.accountRef : "";
  const name = typeof details.name === "string" ? details.name : "";
  if (code && name) return `${code} · ${name}`;
  if (code) return code;
  if (accountRef && name) return `${accountRef} · ${name}`;
  if (accountRef) return accountRef;
  if (name && event.entityType === "OpticalSplitter") {
    const ratio = typeof details.ratio === "number" ? ` · 1:${details.ratio}` : "";
    return `${name}${ratio}`;
  }
  if (event.entityType === "FatPort" && typeof details.number === "number") return `FAT port ${details.number}`;
  if (event.entityType === "FiberConnection" && typeof details.endpointAId === "string" && typeof details.endpointBId === "string") {
    return `Splice proposal · ${details.endpointAId} ↔ ${details.endpointBId}`;
  }
  return `${event.entityType} · ${event.entityId}`;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function humanize(value: string): string {
  return value.toLowerCase().split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
