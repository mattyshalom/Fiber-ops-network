"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, ArrowRight, CircleHelp, Clock3, LoaderCircle, Map as MapIcon, RefreshCw, ShieldCheck, Users } from "lucide-react";

type DegradationBand = "OK" | "WARNING" | "CRITICAL" | "FAIL";
type SlaRisk = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" | "UNKNOWN";

type HealthData = {
  lastRunAt: string | null;
  closureCount: number;
  notComputed: number;
  summary: Record<DegradationBand, number>;
  closures: Array<{ id: string; code: string; name: string; status: string; degradationPct: number; band: DegradationBand; computedAt: string | null }>;
};

type SlaData = {
  lastRun: { at: string; horizonDays: number | null } | null;
  customerCount: number;
  summary: Record<SlaRisk, number>;
  atRisk: Array<{ id: string; accountRef: string; name: string; slaRiskScore: string }>;
};

/** null = feature switched off for this deployment (API answered 404). */
type Section<T> = { data: T | null; enabled: boolean };

/** A nightly job older than this is flagged as possibly out of date. */
const STALE_AFTER_MS = 36 * 60 * 60 * 1000;
const CLOSURE_LIST_LIMIT = 10;

const BAND_PILL: Record<DegradationBand, string> = { OK: "ops-low", WARNING: "ops-high", CRITICAL: "ops-critical", FAIL: "ops-critical" };
const RISK_PILL: Record<string, string> = { LOW: "ops-low", MEDIUM: "ops-medium", HIGH: "ops-high", CRITICAL: "ops-critical" };

async function loadSection<T>(url: string): Promise<Section<T>> {
  const response = await fetch(url, { credentials: "include" });
  if (response.status === 404) return { data: null, enabled: false };
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? "Unable to load network health.");
  return { data: result as T, enabled: true };
}

/** onOpenMap opens the network map with the at-risk overlay switched on. */
export function NetworkHealthWorkspace({ onOpenClosures, onOpenMap }: { onOpenClosures: () => void; onOpenMap: () => void }) {
  const [health, setHealth] = useState<Section<HealthData> | null>(null);
  const [sla, setSla] = useState<Section<SlaData> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attentionOnly, setAttentionOnly] = useState(false);

  const refresh = useCallback(async () => {
    setError("");
    const [nextHealth, nextSla] = await Promise.all([
      loadSection<HealthData>("/api/p5/health"),
      loadSection<SlaData>("/api/p5/sla"),
    ]);
    setHealth(nextHealth);
    setSla(nextSla);
  }, []);

  useEffect(() => {
    let active = true;
    refresh().catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load network health.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [refresh]);

  const h = health?.data ?? null;
  const s = sla?.data ?? null;
  const closuresNeedingAttention = h ? h.summary.WARNING + h.summary.CRITICAL + h.summary.FAIL : 0;
  const severeClosures = h ? h.summary.CRITICAL + h.summary.FAIL : 0;
  const customersAtRisk = s ? s.summary.CRITICAL + s.summary.HIGH + s.summary.MEDIUM : 0;
  const visibleClosures = (h?.closures ?? []).filter((c) => !attentionOnly || c.band !== "OK").slice(0, CLOSURE_LIST_LIMIT);
  const neitherEnabled = health && sla && !health.enabled && !sla.enabled;

  return <div className="operations-overview network-health">
    <div className="section-heading">
      <div>
        <span className="eyebrow">PREDICTIVE HEALTH</span>
        <h1>Network health</h1>
        <p>Closures wearing out and customers whose optical margin is running thin, from the nightly forecasts.</p>
      </div>
      <div className="health-actions">
        <button type="button" className="soft-button" onClick={onOpenMap}><MapIcon size={14} /> Show on map</button>
        <button type="button" className="soft-button" onClick={() => {
          setLoading(true);
          refresh().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to refresh network health.")).finally(() => setLoading(false));
        }} disabled={loading}><RefreshCw size={14} /> Refresh</button>
      </div>
    </div>

    {error && <div className="error-banner ops-message" role="alert"><AlertTriangle size={15} />{error}</div>}

    {loading && !health ? <div className="panel ops-loading"><LoaderCircle size={17} className="spin" /> Loading network health…</div>
      : neitherEnabled ? <div className="panel ops-empty">Predictive health is not enabled for this deployment. An administrator can turn it on with P5_DEGRADATION_JOB_ENABLED and P5_SLA_FORECAST_ENABLED.</div>
      : health && sla && <>
        <section className="ops-stat-grid" aria-label="Network health summary">
          <SummaryCard icon={AlertTriangle} label="Closures needing attention" value={h ? closuresNeedingAttention : null}
            detail={h ? `${severeClosures} critical or failing · ${h.summary.WARNING} warning` : "Closure forecast not enabled"}
            tone={severeClosures ? "red" : closuresNeedingAttention ? "amber" : "green"} />
          <SummaryCard icon={Users} label="Customers at SLA risk" value={s ? customersAtRisk : null}
            detail={s ? `${s.summary.CRITICAL} critical · ${s.summary.HIGH} high · ${s.summary.MEDIUM} medium` : "SLA forecast not enabled"}
            tone={s?.summary.CRITICAL ? "red" : customersAtRisk ? "amber" : "green"} />
          <SummaryCard icon={CircleHelp} label="Customers not assessed" value={s ? s.summary.UNKNOWN : null}
            detail={s ? `of ${s.customerCount} active · no complete traced path` : "SLA forecast not enabled"}
            tone={s?.summary.UNKNOWN ? "blue" : "green"} />
          <SummaryCard icon={ShieldCheck} label="Healthy closures" value={h ? h.summary.OK : null}
            detail={h ? `of ${h.closureCount} in service${h.notComputed ? ` · ${h.notComputed} not yet scored` : ""}` : "Closure forecast not enabled"}
            tone="green" />
        </section>

        <div className="ops-content-grid">
          <section className="panel ops-panel" aria-label="Closure degradation">
            <div className="ops-panel-heading">
              <div><span className="eyebrow">CLOSURE DEGRADATION</span><h2>Highest wear first</h2></div>
              <button type="button" className="text-action ops-panel-link" onClick={onOpenClosures}>Closure tracking <ArrowRight size={13} /></button>
            </div>
            {!health.enabled ? <div className="ops-empty">Closure forecasts are not enabled (P5_DEGRADATION_JOB_ENABLED).</div> : h && <>
              <RunStatus label="Degradation job" at={h.lastRunAt} command="npm run p5:degradation" />
              <div className="health-filter" role="group" aria-label="Closure filter">
                <button type="button" className={`soft-button ${!attentionOnly ? "active" : ""}`} aria-pressed={!attentionOnly} onClick={() => setAttentionOnly(false)}>All ({h.closureCount - h.notComputed})</button>
                <button type="button" className={`soft-button ${attentionOnly ? "active" : ""}`} aria-pressed={attentionOnly} onClick={() => setAttentionOnly(true)}>Needs attention ({closuresNeedingAttention})</button>
              </div>
              {visibleClosures.length ? <ul className="ops-work-list">
                {visibleClosures.map((closure) => <li key={closure.id}>
                  <div className="ops-work-main">
                    <strong>{closure.code} · {closure.name}</strong>
                    <small><span className={`ops-pill ${BAND_PILL[closure.band]}`}>{humanize(closure.band)}</span><span className="ops-pill">{humanize(closure.status)}</span></small>
                  </div>
                  <div className="health-metric"><strong>{closure.degradationPct.toFixed(1)}%</strong><small>degradation</small></div>
                </li>)}
              </ul> : <div className="ops-empty">{attentionOnly ? "No closures need attention." : h.lastRunAt ? "No closures in service." : "No closures scored yet."}</div>}
              {h.closures.length > CLOSURE_LIST_LIMIT && !attentionOnly && <p className="ops-footnote">Showing the {CLOSURE_LIST_LIMIT} most degraded of {h.closures.length} scored closures.</p>}
            </>}
          </section>

          <section className="panel ops-panel" aria-label="Customer SLA risk">
            <div className="ops-panel-heading">
              <div><span className="eyebrow">SLA FORECAST{s?.lastRun?.horizonDays ? ` · ${s.lastRun.horizonDays} DAYS` : ""}</span><h2>Customers at risk</h2></div>
              <button type="button" className="text-action ops-panel-link" onClick={onOpenMap}>Show on map <ArrowRight size={13} /></button>
            </div>
            {!sla.enabled ? <div className="ops-empty">SLA forecasts are not enabled (P5_SLA_FORECAST_ENABLED).</div> : s && <>
              <RunStatus label="SLA forecast job" at={s.lastRun?.at ?? null} command="npm run p5:sla-forecast" />
              {!s.lastRun ? <div className="ops-empty">Risk scores appear after the forecast has run once.</div>
                : s.atRisk.length ? <ul className="ops-work-list">
                  {s.atRisk.map((customer) => <li key={customer.id}>
                    <div className="ops-work-main">
                      <strong>{customer.accountRef} · {customer.name}</strong>
                      <small><span className={`ops-pill ${RISK_PILL[customer.slaRiskScore] ?? ""}`}>{humanize(customer.slaRiskScore)} risk</span></small>
                    </div>
                  </li>)}
                </ul>
                : <p className="ops-sla-clear">No assessed customer is forecast to lose optical margin.</p>}
              {s.lastRun && s.summary.UNKNOWN > 0 && <p className="health-note"><CircleHelp size={13} />
                {s.summary.UNKNOWN} customer{s.summary.UNKNOWN === 1 ? " has" : "s have"} no complete path to a PoP, so no estimate is possible. Assign a FAT port with a drop cable and commission the splices to include {s.summary.UNKNOWN === 1 ? "it" : "them"}.</p>}
            </>}
          </section>
        </div>

        <p className="ops-footnote">
          Degradation combines closure age (20 years = 100%) with 0.35% per active splice: Warning from 70%, Critical from 90%, Fail from 98%.
          SLA risk uses the same optical budget as the connection trace, minus expected drift over the forecast horizon: Critical when the
          signal is forecast below receiver sensitivity, High under the warning margin, Medium within 2 dB above it. Forecasts are estimates, not measured power.
        </p>
      </>}
  </div>;
}

function RunStatus({ label, at, command }: { label: string; at: string | null; command: string }) {
  if (!at) return <p className="health-note health-note-warn"><Clock3 size={13} />{label} has not run yet. Schedule <code>{command}</code> nightly.</p>;
  const stale = Date.now() - new Date(at).getTime() > STALE_AFTER_MS;
  return <p className={`health-note ${stale ? "health-note-warn" : ""}`}>
    <Activity size={13} />{label} last ran {ageLabel(at)} ago{stale ? " — results may be out of date; check the nightly schedule." : "."}
  </p>;
}

function SummaryCard({ icon: Icon, label, value, detail, tone }: {
  icon: typeof AlertTriangle;
  label: string;
  value: number | null;
  detail: string;
  tone: "amber" | "blue" | "green" | "red";
}) {
  return <article className="panel ops-stat-card">
    <span className={`ops-stat-icon ops-tone-${tone}`}><Icon size={16} /></span>
    <span className="ops-stat-label">{label}</span>
    <strong>{value ?? "—"}</strong>
    <small>{detail}</small>
  </article>;
}

function humanize(value: string) {
  return value.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function ageLabel(value: string) {
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return "moments";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
