"use client";

import { incidentPlace, incidentRef } from "@/lib/incident-ref";
import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ClipboardCheck,
  Clock3,
  LoaderCircle,
  Map,
  RefreshCw,
  Router,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";

type IncidentItem = {
  id: string;
  title: string;
  status: string;
  currentTeam: string;
  severity: string;
  createdAt: string;
  updatedAt: string;
  assignedTo: { displayName: string } | null;
  asset: { code: string; name: string } | null;
  device?: { name: string } | null;
  region: { name: string } | null;
};
type SurveyItem = {
  id: string;
  title: string;
  status: string;
  updatedAt: string;
  assignedTo: { displayName: string } | null;
  asset: { code: string; name: string };
};
type ActivityItem = {
  id: string;
  action: string;
  entityType: string;
  label: string;
  createdAt: string;
  actor: string;
};
type OverviewData = {
  incidentAccess: boolean;
  surveyAccess?: boolean;
  incidentSummary: { active: number; noc: number; engineering: number; awaitingCustomer: number };
  oldestIncidents: IncidentItem[];
  slaSummary: {
    enabled: boolean;
    overdueCount: number;
    overdueIncidents: Array<Pick<IncidentItem, "id" | "title" | "status" | "currentTeam" | "severity" | "createdAt" | "asset" | "region"> & {
      sla: { tier: string; targetMinutes: number; elapsedMinutes: number; remainingMinutes: number; overdue: boolean };
    }>;
  };
  surveySummary: { assigned: number; inProgress: number; submitted: number; needsAttention: number };
  activeSurveys: SurveyItem[];
  activity: ActivityItem[];
};
type Props = {
  role: string;
  onOpenIncidents: () => void;
  onOpenSurveys: () => void;
  onOpenAudit: () => void;
  onOpenMap: () => void;
};

export function OperationsOverview({ role, onOpenIncidents, onOpenSurveys, onOpenAudit, onOpenMap }: Props) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setError("");
    const response = await fetch("/api/operations/overview");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Unable to load the operations overview.");
    setData(result);
  }, []);

  useEffect(() => {
    let active = true;
    refresh().catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load the operations overview.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [refresh]);

  const surveyReviewCount = (data?.surveySummary.submitted ?? 0) + (data?.surveySummary.needsAttention ?? 0);

  return <div className="operations-overview">
    <div className="section-heading">
      <div>
        <span className="eyebrow">NETWORK OPERATIONS</span>
        <h1>Operations overview</h1>
        <p>See the oldest work, team queues and field checks that need attention.</p>
      </div>
      <button type="button" className="soft-button" onClick={() => {
        setLoading(true);
        refresh().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to refresh the overview.")).finally(() => setLoading(false));
      }} disabled={loading}><RefreshCw size={14} /> Refresh</button>
    </div>

    {error && <div className="error-banner ops-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    <div className="ops-toolbar">
      {data?.incidentAccess && <button type="button" className="soft-button" onClick={onOpenIncidents}><AlertTriangle size={14} /> Incident queue <ArrowRight size={13} /></button>}
      {data?.surveyAccess !== false && <button type="button" className="soft-button" onClick={onOpenSurveys}><ClipboardCheck size={14} /> Surveys & fieldwork <ArrowRight size={13} /></button>}
      {data?.surveyAccess !== false && <button type="button" className="soft-button" onClick={onOpenMap}><Map size={14} /> Network map <ArrowRight size={13} /></button>}
      <button type="button" className="soft-button" onClick={onOpenAudit}><Activity size={14} /> Audit history <ArrowRight size={13} /></button>
    </div>

    {loading && !data ? <div className="panel ops-loading"><LoaderCircle size={17} className="spin" /> Loading operations overview…</div> : data && <>
      {data.incidentAccess && <section className="ops-stat-grid" aria-label="Incident summary">
        <SummaryCard icon={AlertTriangle} label="Active incidents" value={data.incidentSummary.active} detail="Open, in progress or awaiting customer" tone="amber" />
        <SummaryCard icon={Router} label="NOC queue" value={data.incidentSummary.noc} detail="Tickets currently owned by NOC" tone="blue" />
        <SummaryCard icon={Wrench} label="Engineering" value={data.incidentSummary.engineering} detail="Tickets with an assigned Engineer" tone="violet" />
        <SummaryCard icon={Users} label="Awaiting customer" value={data.incidentSummary.awaitingCustomer} detail="Support follow-up required" tone="green" />
      </section>}

      {data.slaSummary.enabled && <section className={`panel ops-sla-warning ${data.slaSummary.overdueCount ? "has-overdue" : ""}`} aria-label="Incident SLA warnings">
        <div className="ops-panel-heading">
          <div><span className="eyebrow">END-TO-END TARGETS</span><h2>{data.slaSummary.overdueCount ? `${data.slaSummary.overdueCount} overdue incident${data.slaSummary.overdueCount === 1 ? "" : "s"}` : "No overdue incidents"}</h2></div>
          <button type="button" className="text-action ops-panel-link" onClick={onOpenIncidents}>Open queue <ArrowRight size={13} /></button>
        </div>
        {data.slaSummary.overdueIncidents.length ? <ul className="ops-sla-list">
          {data.slaSummary.overdueIncidents.slice(0, 5).map((incident) => <li key={incident.id}>
            <div><strong>{incidentRef(incident)} · {incident.title}</strong><span>{humanize(incident.currentTeam)} · {humanize(incident.status)} · {humanize(incident.sla.tier)}</span></div>
            <small>{durationLabel(incident.sla.elapsedMinutes - incident.sla.targetMinutes)} overdue</small>
          </li>)}
        </ul> : <p className="ops-sla-clear">Configured business-hour targets are currently on track.</p>}
      </section>}

      {data.surveyAccess !== false && <section className="ops-stat-grid ops-survey-stats" aria-label="Fieldwork summary">
        <SummaryCard icon={ClipboardCheck} label="Fieldwork in progress" value={data.surveySummary.inProgress} detail={`${data.surveySummary.assigned} assigned and not started`} tone="blue" />
        <SummaryCard icon={ShieldCheck} label="Survey review queue" value={surveyReviewCount} detail={`${data.surveySummary.submitted} submitted · ${data.surveySummary.needsAttention} needs attention`} tone={surveyReviewCount ? "amber" : "green"} />
      </section>}

      <div className={`ops-content-grid ${data.incidentAccess && data.surveyAccess !== false ? "" : "ops-single-column"}`}>
        {data.incidentAccess && <section className="panel ops-panel">
          <div className="ops-panel-heading">
            <div><span className="eyebrow">OLDEST FIRST</span><h2>Incidents needing attention</h2></div>
            <button type="button" className="text-action ops-panel-link" onClick={onOpenIncidents}>Open queue <ArrowRight size={13} /></button>
          </div>
          {data.oldestIncidents.length ? <ul className="ops-work-list">
              {data.oldestIncidents.map((incident) => <li key={incident.id}>
                <div className="ops-work-main">
                  <strong>{incidentRef(incident)} · {incident.title}</strong>
                  <span>{incidentPlace(incident)}{incident.region ? ` · ${incident.region.name}` : ""}</span>
                  <small><span className={`ops-pill ops-${incident.severity.toLowerCase()}`}>{humanize(incident.severity)}</span><span className="ops-pill">{humanize(incident.currentTeam)}</span><span className="ops-pill">{humanize(incident.status)}</span></small>
                </div>
                <div className="ops-work-age"><Clock3 size={13} /><span>{ageLabel(incident.createdAt)}</span><small>{incident.assignedTo?.displayName ?? "Team queue"}</small></div>
              </li>)}
            </ul> : <div className="ops-empty">No active incidents in your visible queue.</div>}
        </section>}

        {data.surveyAccess !== false && <section className="panel ops-panel">
          <div className="ops-panel-heading">
            <div><span className="eyebrow">FIELD OPERATIONS</span><h2>Surveys needing attention</h2></div>
            <button type="button" className="text-action ops-panel-link" onClick={onOpenSurveys}>Open fieldwork <ArrowRight size={13} /></button>
          </div>
          {data.activeSurveys.length ? <ul className="ops-work-list ops-survey-list">
            {data.activeSurveys.map((survey) => <li key={survey.id}>
              <div className="ops-work-main">
                <strong>{survey.asset.code} · {survey.title}</strong>
                <span>{survey.asset.name}</span>
                <small><span className={`ops-pill ops-survey-${survey.status.toLowerCase()}`}>{humanize(survey.status)}</span><span>{survey.assignedTo?.displayName ?? "Unassigned"}</span></small>
              </div>
              <div className="ops-work-age"><Clock3 size={13} /><span>{ageLabel(survey.updatedAt)}</span><small>since update</small></div>
            </li>)}
          </ul> : <div className="ops-empty">No assigned surveys need attention.</div>}
        </section>}

        <section className="panel ops-panel ops-activity-panel">
          <div className="ops-panel-heading">
            <div><span className="eyebrow">RECENT CHANGES</span><h2>Operational activity</h2></div>
            <button type="button" className="text-action ops-panel-link" onClick={onOpenAudit}>View audit <ArrowRight size={13} /></button>
          </div>
          {data.activity.length ? <ul className="ops-activity-list">
            {data.activity.map((event) => <li key={event.id}>
              <span className="ops-activity-dot" />
              <div><strong>{humanize(event.action)}</strong><span>{event.label}</span><small>{event.actor} · {humanize(event.entityType)}</small></div>
              <time dateTime={event.createdAt}>{ageLabel(event.createdAt)}</time>
            </li>)}
          </ul> : <div className="ops-empty">No recent activity to show.</div>}
        </section>
      </div>
      <p className="ops-footnote">{data.slaSummary.enabled ? "SLA warnings use configured business hours and end when Support closes the incident; dashboard warnings are the only escalation channel." : "Incident and survey aging is informational. Incident SLA timers are inactive until an administrator configures and enables targets."}</p>
    </>}

    {!loading && !data && !error && <div className="panel ops-empty">Overview data is not available.</div>}
    <span className="ops-role-context">View: {humanize(role)}</span>
  </div>;
}

function SummaryCard({ icon: Icon, label, value, detail, tone }: {
  icon: typeof AlertTriangle;
  label: string;
  value: number;
  detail: string;
  tone: "amber" | "blue" | "violet" | "green";
}) {
  return <article className="panel ops-stat-card">
    <span className={`ops-stat-icon ops-tone-${tone}`}><Icon size={16} /></span>
    <span className="ops-stat-label">{label}</span>
    <strong>{value}</strong>
    <small>{detail}</small>
  </article>;
}

function humanize(value: string) {
  return value.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function ageLabel(value: string) {
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  if (!Number.isFinite(elapsed)) return "Unknown age";
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return remainingMinutes ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours ? `${days}d ${remainingHours}h` : `${days}d`;
}

function durationLabel(totalMinutes: number) {
  const minutes = Math.max(0, totalMinutes);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  const remainingMinutes = minutes % 60;
  if (days) return `${days}d ${remainingHours}h`;
  if (hours) return `${hours}h ${remainingMinutes}m`;
  return `${remainingMinutes}m`;
}
