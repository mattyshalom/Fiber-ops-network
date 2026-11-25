"use client";

import { incidentPlace, incidentRef } from "@/lib/incident-ref";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Download, LoaderCircle, RefreshCw } from "lucide-react";

type ReportFilters = {
  from: string;
  to: string;
  status: string;
  severity: string;
};
type ReportIncident = {
  id: string;
  title: string;
  status: string;
  currentTeam: string;
  severity: string;
  category: string;
  confirmationRound: number;
  createdAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
  assignedTo: { displayName: string } | null;
  asset: { code: string; name: string } | null;
  region: { name: string } | null;
  _count: { customers: number; communications: number };
};
type ReportSummary = {
  total: number;
  active: number;
  awaitingCustomer: number;
  closed: number;
  reopened?: number;
  averageResolutionHours: number | null;
  severityCounts?: Record<string, number>;
  statusBreakdown?: Record<string, number>;
  severityBreakdown?: Record<string, number>;
  categoryBreakdown?: Record<string, number>;
  topAssetCodes?: { code: string; count: number }[];
  regionCounts?: Record<string, number>;
  statusLabels?: Record<string, string>;
  severityLabels?: Record<string, string>;
};

type ReportData = {
  filters: { from: string | null; to: string | null; status: string; severity: string };
  summary: ReportSummary;
  incidents: ReportIncident[];
};

const statuses = ["ALL", "OPEN", "ACKNOWLEDGED", "IN_PROGRESS", "AWAITING_CUSTOMER", "RESOLVED", "CLOSED"];
const severities = ["ALL", "LOW", "MEDIUM", "HIGH", "CRITICAL"];

function dateInputValue(date: Date) {
  return date.toISOString().slice(0, 10);
}

function initialFilters(): ReportFilters {
  const to = new Date();
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - 29);
  return { from: dateInputValue(from), to: dateInputValue(to), status: "ALL", severity: "ALL" };
}

function humanize(value: string) {
  return value.toLowerCase().replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatDate(value: string | null) {
  return value ? new Date(value).toLocaleString() : "—";
}

function formatDuration(hours: number | null) {
  if (hours === null) return "—";
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  return `${hours.toFixed(1)} h`;
}

export function IncidentReportsWorkspace() {
  const [draft, setDraft] = useState<ReportFilters>(initialFilters);
  const [applied, setApplied] = useState<ReportFilters>(initialFilters);
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const reportUrl = useCallback((filters: ReportFilters, format: "json" | "csv") => {
    const params = new URLSearchParams({ ...filters, format });
    return `/api/reports/incidents?${params.toString()}`;
  }, []);

  const loadReport = useCallback(async (filters: ReportFilters) => {
    setError("");
    const response = await fetch(reportUrl(filters, "json"));
    const result = await response.json() as ReportData & { error?: string };
    if (!response.ok) throw new Error(result.error ?? "Unable to load incident report.");
    return result;
  }, [reportUrl]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadReport(applied).then((result) => {
      if (active) setData(result);
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load incident report.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [applied, loadReport]);

  function submitFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setApplied(draft);
  }

  const summary = data?.summary;
  const csvUrl = reportUrl(applied, "csv");
  const severityCounts = summary?.severityBreakdown ?? summary?.severityCounts ?? {};
  const statusCounts = summary?.statusBreakdown ?? {};
  const categoryCounts = summary?.categoryBreakdown ?? {};
  const topAssets = summary?.topAssetCodes ?? [];
  const maxSeverity = Math.max(1, ...Object.values(severityCounts).map(Number));
  const maxStatus = Math.max(1, ...Object.values(statusCounts).map(Number));

  return <div className="incident-reports-page">
    <div className="section-heading">
      <div><span className="eyebrow">OPERATIONS REPORTING</span><h1>Incident reports</h1><p>Review incident volumes, resolution time, unstable links and customer follow-up for the selected period.</p></div>
      <a className="soft-button incident-report-export" href={csvUrl}><Download size={14} /> Export CSV</a>
    </div>

    <form className="incident-report-filters panel" onSubmit={submitFilters}>
      <label><span className="field-label">Opened from (UTC)</span><input className="text-input" type="date" value={draft.from} max={draft.to} onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))} required /></label>
      <label><span className="field-label">Opened to (UTC)</span><input className="text-input" type="date" value={draft.to} min={draft.from} onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))} required /></label>
      <label><span className="field-label">Status</span><select className="select-input" value={draft.status} onChange={(event) => setDraft((current) => ({ ...current, status: event.target.value }))}>{statuses.map((status) => <option key={status} value={status}>{status === "ALL" ? "All statuses" : humanize(status)}</option>)}</select></label>
      <label><span className="field-label">Severity</span><select className="select-input" value={draft.severity} onChange={(event) => setDraft((current) => ({ ...current, severity: event.target.value }))}>{severities.map((severity) => <option key={severity} value={severity}>{severity === "ALL" ? "All severities" : humanize(severity)}</option>)}</select></label>
      <button type="submit" className="primary-button" disabled={loading}><RefreshCw size={14} /> Run report</button>
    </form>

    {error && <div className="error-banner incident-report-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {loading && !data ? <div className="panel incident-report-loading"><LoaderCircle size={17} className="spin" /> Loading incident report…</div> : data && <>
      <section className="incident-report-summary" aria-label="Incident report summary">
        <SummaryCard label="Incidents" value={summary?.total ?? 0} />
        <SummaryCard label="Active" value={summary?.active ?? 0} />
        <SummaryCard label="Awaiting customer" value={summary?.awaitingCustomer ?? 0} />
        <SummaryCard label="Closed" value={summary?.closed ?? 0} />
        <SummaryCard label="Reopened" value={summary?.reopened ?? 0} />
        <SummaryCard label="Avg. time to resolution" value={formatDuration(summary?.averageResolutionHours ?? null)} />
      </section>

      <div className="incident-report-charts" style={{ display: "grid", gap: "1rem", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", marginBottom: "1rem" }}>
        <section className="panel" style={{ padding: "1rem" }}>
          <h3 style={{ margin: "0 0 0.75rem", fontSize: "0.95rem" }}>Incidents by severity</h3>
          {Object.keys(severityCounts).length ? <div style={{ display: "grid", gap: "0.5rem" }}>
            {Object.entries(severityCounts).sort((a, b) => (["CRITICAL","HIGH","MEDIUM","LOW"].indexOf(a[0]) - ["CRITICAL","HIGH","MEDIUM","LOW"].indexOf(b[0]))).map(([key, count]) => (
              <div key={key} style={{ display: "grid", gridTemplateColumns: "90px 1fr 36px", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem" }}>
                <span>{humanize(key)}</span>
                <div style={{ background: "var(--border, #e5e7eb)", borderRadius: "999px", height: "8px", overflow: "hidden" }}>
                  <div style={{ width: `${(Number(count) / maxSeverity) * 100}%`, height: "100%", background: key === "CRITICAL" ? "#dc2626" : key === "HIGH" ? "#f97316" : key === "MEDIUM" ? "#f59e0b" : "#6b7280", borderRadius: "999px" }} />
                </div>
                <strong style={{ textAlign: "right" }}>{count}</strong>
              </div>
            ))}
          </div> : <p style={{ margin: 0, color: "var(--muted, #6b7280)", fontSize: "0.85rem" }}>No severity data for this period.</p>}
        </section>

        <section className="panel" style={{ padding: "1rem" }}>
          <h3 style={{ margin: "0 0 0.75rem", fontSize: "0.95rem" }}>Incidents by status</h3>
          {Object.keys(statusCounts).length ? <div style={{ display: "grid", gap: "0.5rem" }}>
            {Object.entries(statusCounts).map(([key, count]) => (
              <div key={key} style={{ display: "grid", gridTemplateColumns: "130px 1fr 36px", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem" }}>
                <span>{humanize(key)}</span>
                <div style={{ background: "var(--border, #e5e7eb)", borderRadius: "999px", height: "8px", overflow: "hidden" }}>
                  <div style={{ width: `${(Number(count) / maxStatus) * 100}%`, height: "100%", background: "var(--accent, #0891b2)", borderRadius: "999px" }} />
                </div>
                <strong style={{ textAlign: "right" }}>{count}</strong>
              </div>
            ))}
          </div> : <p style={{ margin: 0, color: "var(--muted, #6b7280)", fontSize: "0.85rem" }}>No status data for this period.</p>}
        </section>

        <section className="panel" style={{ padding: "1rem" }}>
          <h3 style={{ margin: "0 0 0.75rem", fontSize: "0.95rem" }}>Most unstable links/assets</h3>
          {topAssets.length ? <ol style={{ margin: 0, paddingLeft: "1.2rem", display: "grid", gap: "0.35rem", fontSize: "0.85rem" }}>
            {topAssets.map((item) => <li key={item.code}><strong>{item.code}</strong> — {item.count} incident{item.count === 1 ? "" : "s"}</li>)}
          </ol> : <p style={{ margin: 0, color: "var(--muted, #6b7280)", fontSize: "0.85rem" }}>No asset incident concentration in this period.</p>}
        </section>

        {Object.keys(categoryCounts).length > 0 && <section className="panel" style={{ padding: "1rem" }}>
          <h3 style={{ margin: "0 0 0.75rem", fontSize: "0.95rem" }}>Incidents by category</h3>
          <div style={{ display: "grid", gap: "0.5rem" }}>
            {Object.entries(categoryCounts).sort((a, b) => Number(b[1]) - Number(a[1])).map(([key, count]) => (
              <div key={key} style={{ display: "flex", justifyContent: "space-between", gap: "0.5rem", fontSize: "0.85rem" }}>
                <span>{humanize(key)}</span><strong>{count}</strong>
              </div>
            ))}
          </div>
        </section>}
      </div>

      <section className="panel incident-report-table-panel">
        <div className="incident-report-table-heading"><div><strong>Incident detail</strong><span>{data.incidents.length} records · opened dates are filtered in UTC</span></div></div>
        {data.incidents.length ? <div className="incident-report-table-wrap"><table className="data-table incident-report-table">
          <thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Owner</th><th>Opened</th><th>Resolved</th><th>Customers</th><th>Contact events</th><th>Round</th></tr></thead>
          <tbody>{data.incidents.map((incident) => <tr key={incident.id}>
            <td><strong>{incidentRef(incident)} · {incident.title}</strong><small>{incidentPlace(incident)}{incident.region ? ` · ${incident.region.name}` : ""} · {humanize(incident.category)}</small></td>
            <td>{humanize(incident.severity)}</td>
            <td>{humanize(incident.status)}</td>
            <td>{incident.assignedTo?.displayName ?? humanize(incident.currentTeam)}</td>
            <td>{formatDate(incident.createdAt)}</td>
            <td>{formatDate(incident.resolvedAt)}</td>
            <td>{incident._count.customers}</td>
            <td>{incident._count.communications}</td>
            <td>{incident.confirmationRound > 1 ? `${incident.confirmationRound} · reopened` : incident.confirmationRound}</td>
          </tr>)}</tbody>
        </table></div> : <div className="incident-report-empty">No incidents match these filters.</div>}
      </section>
      <p className="incident-report-footnote">The report follows your incident-queue permissions. Resolution time is measured from opening to the latest resolution; CSV export uses the same filters.</p>
    </>}
  </div>;
}

function SummaryCard({ label, value }: { label: string; value: string | number }) {
  return <article className="incident-report-summary-card"><span>{label}</span><strong>{value}</strong></article>;
}
