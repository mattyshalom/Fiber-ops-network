"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, CheckCircle2, ChevronDown, Download, ChevronLeft, ChevronRight, CircleAlert, CircleMinus, Info, LoaderCircle, Lock, RotateCcw, TriangleAlert } from "lucide-react";
import { formatMetricValue, KPI_ROLE_LABEL, MIN_SAMPLES, RATING_LABEL, type KpiRole, type MetricKind, type MetricResult } from "@/lib/kpi/catalog";
import { periodLabel, shiftPeriod } from "@/lib/kpi/periods";

/** Staff KPIs and monthly appraisals (docs/kpi.md). */

/** Window event: my appraisals changed (the navigation badge re-checks). */
export const KPI_CHANGED = "fo-kpi-changed";

type Overall = { score: number | null; coverage: number; suggestedRating: number | null };
type Appraisal = { id: string; period: string; status: "DRAFT" | "SIGNED"; rating: number | null; comment: string | null; overallScore: number | null; signedAt: string | null; staffAcknowledgedAt: string | null; staffComment: string | null };
type ScorecardData = {
  user: { id: string; displayName: string; role: KpiRole; isActive: boolean; supervisorId: string | null };
  period: string; currentPeriod: string; live: boolean; frozen: boolean; notes: string[];
  metrics: MetricResult[]; overall: Overall; appraisal: Appraisal | null;
  canAppraise: boolean; canSign: boolean; canReopen: boolean; canAcknowledge: boolean;
};
type TeamRow = { user: ScorecardData["user"]; overall: Overall; scored: number; scorable: number; belowTarget: string[]; appraisal: { status: string; rating: number | null; acknowledged: boolean } | null };
type TeamData = { period: string; currentPeriod: string; live: boolean; notes: string[]; supervisors: Array<{ id: string; displayName: string }>; people: TeamRow[] };
type YearHistory = { year: number; months: Array<{ period: string; rating: number | null; overallScore: number | null; acknowledged: boolean; signed: boolean }>; quarters: Array<{ quarter: number; signedMonths: number; averageRating: number | null; averageScore: number | null }>; total: { signedMonths: number; averageRating: number | null; averageScore: number | null } };
type TargetRole = { role: KpiRole; label: string; metrics: Array<{ metric: string; label: string; description: string; kind: MetricKind; default: { target: number; weight: number }; target: number; weight: number; enabled: boolean }> };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? "Request failed.");
  return data as T;
}

/** Score bands: on target / close / well below, always shown with an icon and words. */
function band(score: number | null) {
  if (score === null) return { tone: "none", label: "Not scored", Icon: CircleMinus };
  if (score >= 100) return { tone: "good", label: "On target", Icon: CheckCircle2 };
  if (score >= 75) return { tone: "warn", label: "Close to target", Icon: TriangleAlert };
  return { tone: "bad", label: "Below target", Icon: CircleAlert };
}

export function KpiWorkspace({ me, isAppraiser, isAdmin, hasKpi }: { me: { id: string; name: string; role: string }; isAppraiser: boolean; isAdmin: boolean; hasKpi: boolean }) {
  const tabs = [isAppraiser && "team", hasKpi && "mine", isAdmin && "targets"].filter(Boolean) as Array<"team" | "mine" | "targets">;
  const [tab, setTab] = useState(tabs[0] ?? "mine");
  const [period, setPeriod] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [person, setPerson] = useState<string | null>(null);
  const onPeriod = useCallback((p: string, c: string) => { setPeriod(p); setCurrent(c); }, []);

  return <div className="kpi-workspace">
    <div className="kpi-top">
      <div className="workspace-title"><span className="eyebrow">STAFF KPIs</span><h1>Performance</h1></div>
      {tabs.length > 1 && <div className="kpi-tabs" role="tablist">{tabs.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => { setTab(t); setPerson(null); }}>{t === "team" ? "Team" : t === "mine" ? "My scorecard" : "Targets"}</button>)}</div>}
      {tab !== "targets" && period && current && <MonthPicker period={period} current={current} onChange={(p) => setPeriod(p)} />}
    </div>
    {tab === "team" && !person && <TeamView period={period} onLoaded={onPeriod} onOpen={setPerson} isAdmin={isAdmin} />}
    {tab === "team" && person && <Scorecard userId={person} period={period} onLoaded={onPeriod} onBack={() => setPerson(null)} />}
    {tab === "mine" && <Scorecard userId="me" period={period} onLoaded={onPeriod} meId={me.id} />}
    {tab === "targets" && <TargetsView />}
  </div>;
}

function MonthPicker({ period, current, onChange }: { period: string; current: string; onChange: (p: string) => void }) {
  return <div className="kpi-month" aria-label="Month">
    <button type="button" className="icon-button small" aria-label="Previous month" onClick={() => onChange(shiftPeriod(period, -1))}><ChevronLeft size={15} /></button>
    <strong>{periodLabel(period)}</strong>
    <button type="button" className="icon-button small" aria-label="Next month" disabled={period >= current} onClick={() => onChange(shiftPeriod(period, 1))}><ChevronRight size={15} /></button>
  </div>;
}

function TeamView({ period, onLoaded, onOpen, isAdmin }: { period: string | null; onLoaded: (p: string, c: string) => void; onOpen: (id: string) => void; isAdmin: boolean }) {
  const [data, setData] = useState<TeamData | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<TeamData>(`/api/kpi/team${period ? `?period=${period}` : ""}`).then((d) => { setData(d); onLoaded(d.period, d.currentPeriod); }).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")), [period, onLoaded]);
  useEffect(() => { setData(null); void load(); }, [load]);
  const assign = async (userId: string, supervisorId: string) => {
    setError("");
    try { await api(`/api/kpi/people/${userId}/supervisor`, { method: "PUT", body: JSON.stringify({ supervisorId: supervisorId || null }) }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to change the team."); }
  };
  if (error && !data) return <div className="form-error" role="alert">{error}</div>;
  if (!data) return <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Working out this month&apos;s figures…</div>;
  const supervisorName = (id: string | null) => data.supervisors.find((s) => s.id === id)?.displayName ?? null;
  const signed = data.people.filter((p) => p.appraisal?.status === "SIGNED").length;
  return <section className="panel kpi-panel">
    <div className="kpi-panel-head">
      <div><h2>{periodLabel(data.period)}{data.live ? " · month to date" : ""}</h2><p className="kpi-sub">{data.live ? "Figures update as work is done. Appraisals can be signed once the month ends." : `${signed} of ${data.people.length} appraisals signed.`}</p></div>
      {isAdmin && <a className="soft-button kpi-export" href={`/api/kpi/export?year=${data.period.slice(0, 4)}`} download><Download size={13} /> Download {data.period.slice(0, 4)} appraisals (CSV)</a>}
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    <Notes notes={data.notes} />
    {!data.people.length ? <p className="kpi-empty">Nobody to appraise yet.</p> : <div className="kpi-table-wrap"><table className="kpi-table">
      <thead><tr><th>Person</th><th>Role</th><th>Supervisor</th><th>Overall (advisory)</th><th>Metrics scored</th><th>Below target</th><th>Appraisal</th></tr></thead>
      <tbody>{data.people.map((p) => {
        const b = band(p.overall.score === null ? null : p.overall.score >= 90 ? 100 : p.overall.score);
        return <tr key={p.user.id}>
          <td><button type="button" className="text-action" onClick={() => onOpen(p.user.id)}>{p.user.displayName}</button>{!p.user.isActive && <small className="kpi-sub"> (inactive)</small>}</td>
          <td>{KPI_ROLE_LABEL[p.user.role]}</td>
          <td>{p.user.role !== "ENGINEER" ? <span className="kpi-sub">—</span>
            : isAdmin && data.supervisors.length ? <select className="select-input compact kpi-select" value={p.user.supervisorId ?? ""} aria-label={`Supervisor of ${p.user.displayName}`} onChange={(e) => void assign(p.user.id, e.target.value)}>
                <option value="">No supervisor (whole field team)</option>
                {data.supervisors.map((s) => <option key={s.id} value={s.id}>{s.displayName}</option>)}
              </select>
            : <span className="kpi-sub">{supervisorName(p.user.supervisorId) ?? "No supervisor"}</span>}</td>
          <td><span className={`kpi-score tone-${b.tone}`}>{p.overall.score ?? "—"}</span>{p.overall.score !== null && p.overall.coverage < 100 && <small className="kpi-sub"> ({p.overall.coverage}% of weight)</small>}</td>
          <td>{p.scored} of {p.scorable}</td>
          <td className="kpi-below">{p.belowTarget.length ? p.belowTarget.join(", ") : "—"}</td>
          <td>{!p.appraisal ? <span className="kpi-chip">Not started</span> : p.appraisal.status === "DRAFT" ? <span className="kpi-chip draft">Draft</span> : <span className="kpi-chip signed">{p.appraisal.rating}/5 · {p.appraisal.acknowledged ? "acknowledged" : "awaiting acknowledgement"}</span>}</td>
        </tr>;
      })}</tbody>
    </table></div>}
  </section>;
}

function Notes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return <ul className="kpi-notes">{notes.map((n) => <li key={n}><Info size={12} aria-hidden /> {n}</li>)}</ul>;
}

function Scorecard({ userId, period, onLoaded, onBack, meId }: { userId: string; period: string | null; onLoaded: (p: string, c: string) => void; onBack?: () => void; meId?: string }) {
  const [data, setData] = useState<ScorecardData | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const d = await api<ScorecardData>(`/api/kpi/people/${userId}${period ? `?period=${period}` : ""}`);
    setData(d);
    onLoaded(d.period, d.currentPeriod);
  }, [userId, period, onLoaded]);
  useEffect(() => { setData(null); setError(""); load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")); }, [load]);
  if (error) return <div className="form-error" role="alert">{error}</div>;
  if (!data) return <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Working out the figures…</div>;

  const self = data.user.id === meId;
  const scored = data.metrics.filter((m) => m.kind !== "count");
  const counts = data.metrics.filter((m) => m.kind === "count");
  const b = band(data.overall.score === null ? null : data.overall.score >= 90 ? 100 : data.overall.score);
  return <div className="kpi-scorecard">
    <section className="panel kpi-panel kpi-summary">
      {onBack && <button type="button" className="icon-button small" aria-label="Back to team" onClick={onBack}><ArrowLeft size={15} /></button>}
      <div className="kpi-who">
        <h2>{self ? "My scorecard" : data.user.displayName}</h2>
        <p className="kpi-sub">{KPI_ROLE_LABEL[data.user.role]} · {periodLabel(data.period)} · {data.frozen ? <><Lock size={11} aria-hidden /> signed, figures frozen</> : data.live ? "month to date" : "month ended"}</p>
      </div>
      <div className="kpi-overall">
        <span className={`kpi-overall-score tone-${b.tone}`}>{data.overall.score ?? "—"}</span>
        <span className="kpi-overall-text">
          <strong>Overall score (advisory)</strong>
          <span>{data.overall.score === null ? "Not enough records this month to score." : `From ${data.overall.coverage}% of the role's weighted metrics.${data.overall.suggestedRating ? ` Suggests ${data.overall.suggestedRating}/5.` : ""}`}</span>
        </span>
      </div>
    </section>
    <Notes notes={data.notes} />
    <section className="panel kpi-panel">
      <h3 className="kpi-h3">What is scored</h3>
      <ul className="kpi-metrics">{scored.map((m) => <MetricRow key={m.key} metric={m} userId={data.user.id} canExclude={data.canAppraise && !data.frozen} onChanged={load} />)}</ul>
    </section>
    {counts.length > 0 && <section className="panel kpi-panel">
      <h3 className="kpi-h3">Workload this month <small className="kpi-sub">(context, not scored)</small></h3>
      <dl className="kpi-counts">{counts.map((m) => <div key={m.key} title={m.description}><dt>{m.label}</dt><dd>{m.value ?? 0}</dd></div>)}</dl>
    </section>}
    <AppraisalPanel data={data} self={self} onChanged={load} />
    <YearHistoryPanel key={`${data.appraisal?.status}-${data.appraisal?.signedAt}-${data.appraisal?.staffAcknowledgedAt}`} userId={data.user.id} year={Number(data.period.slice(0, 4))} />
  </div>;
}

function MetricRow({ metric: m, userId, canExclude, onChanged }: { metric: MetricResult; userId: string; canExclude: boolean; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [excluding, setExcluding] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const b = band(m.score);
  const targetText = m.kind === "rate" ? `target ${m.target}%` : `target ${formatMetricValue("time", m.target)} or less`;
  // Bar: share of target reached (rate) or how far inside the time target (time), capped at 100.
  const width = m.score ?? 0;
  const exclude = async (s: MetricResult["samples"][number]) => {
    setError("");
    try { await api("/api/kpi/exclusions", { method: "POST", body: JSON.stringify({ userId, entityType: s.entityType, entityId: s.entityId, reason }) }); setExcluding(null); setReason(""); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to leave it out."); }
  };
  const include = async (id: string) => {
    try { await api(`/api/kpi/exclusions/${id}`, { method: "DELETE" }); await onChanged(); } catch (e) { setError(e instanceof Error ? e.message : "Unable to count it again."); }
  };
  return <li className={`kpi-metric ${m.enabled ? "" : "off"}`}>
    <div className="kpi-metric-main">
      <div className="kpi-metric-name"><strong>{m.label}</strong><span className="kpi-sub">{m.description}</span></div>
      <div className="kpi-metric-figures">
        <span className="kpi-value">{m.enough ? formatMetricValue(m.kind, m.value) : "—"}</span>
        <span className="kpi-sub">{targetText}{m.roleAverage !== null && ` · role average ${formatMetricValue(m.kind, m.roleAverage)}`}{m.enabled ? ` · weight ${m.weight}` : " · not scored (turned off)"}</span>
      </div>
      <div className={`kpi-status tone-${m.enough ? b.tone : "none"}`}>
        <b.Icon size={13} aria-hidden /> {m.enough ? `${b.label}${m.score !== null ? ` · ${m.score}` : ""}` : `Needs ${MIN_SAMPLES} records (has ${m.count})`}
        <span className="kpi-bar" aria-hidden><i style={{ width: `${m.enough ? width : 0}%` }} /></span>
      </div>
    </div>
    <button type="button" className="text-action kpi-records-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
      <ChevronDown size={12} className={open ? "kpi-rot" : ""} /> {m.count + m.excludedCount} record{m.count + m.excludedCount === 1 ? "" : "s"}{m.excludedCount ? ` (${m.excludedCount} left out)` : ""}
    </button>
    {open && <div className="kpi-records">
      {!m.samples.length ? <p className="kpi-sub">No records this month.</p> : <table className="kpi-table compact">
        <thead><tr><th>When</th><th>Record</th><th>{m.kind === "rate" ? "Result" : "Time"}</th>{canExclude && <th><span className="sr-only">Action</span></th>}</tr></thead>
        <tbody>{m.samples.map((s) => <tr key={`${s.entityType}:${s.entityId}:${s.at}`} className={s.excluded ? "excluded" : ""}>
          <td>{new Date(s.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
          <td>{s.label}{s.excluded && <small className="kpi-sub"> — left out: {s.reason}</small>}</td>
          <td>{m.kind === "rate" ? (s.value ? "Met" : "Missed") : formatMetricValue("time", s.value)}</td>
          {canExclude && <td className="kpi-row-action">{s.excluded
            ? <button type="button" className="text-action" onClick={() => void include(s.exclusionId!)}><RotateCcw size={11} /> Count again</button>
            : excluding === `${s.entityType}:${s.entityId}`
              ? <span className="kpi-exclude"><input className="text-input" autoFocus placeholder="Reason (e.g. estate refused access)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label="Reason for leaving this record out" />
                  <button type="button" className="soft-button" disabled={reason.trim().length < 5} onClick={() => void exclude(s)}>Leave out</button>
                  <button type="button" className="text-action" onClick={() => { setExcluding(null); setReason(""); }}>Cancel</button></span>
              : <button type="button" className="text-action" onClick={() => { setExcluding(`${s.entityType}:${s.entityId}`); setReason(""); }}>Leave out…</button>}</td>}
        </tr>)}</tbody>
      </table>}
      {error && <div className="form-error" role="alert">{error}</div>}
    </div>}
  </li>;
}

function AppraisalPanel({ data, self, onChanged }: { data: ScorecardData; self: boolean; onChanged: () => Promise<void> }) {
  const a = data.appraisal;
  const [rating, setRating] = useState<number | null>(a?.rating ?? null);
  const [comment, setComment] = useState(a?.comment ?? "");
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  useEffect(() => { setRating(a?.rating ?? null); setComment(a?.comment ?? ""); }, [a?.rating, a?.comment, a?.id]);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(""); setSaved("");
    try { await fn(); setSaved(done); await onChanged(); } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong."); } finally { setBusy(false); }
  };
  const put = (action: "save" | "sign" | "reopen") => api(`/api/kpi/people/${data.user.id}/appraisal`, { method: "PUT", body: JSON.stringify({ period: data.period, action, rating, comment }) });

  // The appraiser's form.
  if (data.canAppraise && a?.status !== "SIGNED") {
    return <section className="panel kpi-panel kpi-appraisal">
      <h3 className="kpi-h3">Appraisal for {periodLabel(data.period)}</h3>
      <p className="kpi-sub">The figures above are a guide. Your rating and comment are the appraisal. {data.overall.suggestedRating ? `The figures suggest ${data.overall.suggestedRating}/5.` : ""}</p>
      <fieldset className="kpi-rating"><legend className="field-label">Rating</legend>
        {[5, 4, 3, 2, 1].map((r) => <label key={r} className={rating === r ? "active" : ""}><input type="radio" name="rating" value={r} checked={rating === r} onChange={() => setRating(r)} /> <strong>{r}</strong> {RATING_LABEL[r]}</label>)}
      </fieldset>
      <label className="kpi-field"><span className="field-label">Comment: what went well, what to improve, any context the figures miss</span>
        <textarea className="text-input" rows={4} maxLength={5000} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
      {error && <div className="form-error" role="alert">{error}</div>}
      {saved && <p className="kpi-saved" role="status">{saved}</p>}
      <div className="kpi-actions">
        <button type="button" className="soft-button" disabled={busy} onClick={() => void run(() => put("save"), "Draft saved. Only appraisers can see it.")}>Save draft</button>
        <button type="button" className="primary-button" disabled={busy || !data.canSign} title={data.canSign ? "" : "A month can be signed once it has ended."} onClick={() => { if (window.confirm("Sign this appraisal? The figures will be frozen and the person will see it.")) void run(() => put("sign"), "Signed."); }}>{busy && <LoaderCircle size={13} className="spin" />} Sign appraisal</button>
        {!data.canSign && <span className="kpi-sub">Signing opens when the month ends.</span>}
      </div>
    </section>;
  }
  if (!a) return self && !data.live ? <section className="panel kpi-panel kpi-appraisal"><h3 className="kpi-h3">Appraisal</h3><p className="kpi-sub">Not signed yet for {periodLabel(data.period)}.</p></section> : null;

  // Signed: everyone involved sees the same record.
  return <section className="panel kpi-panel kpi-appraisal">
    <h3 className="kpi-h3">Appraisal for {periodLabel(data.period)}</h3>
    <div className="kpi-signed">
      <span className="kpi-rating-big">{a.rating}/5</span>
      <div><strong>{a.rating ? RATING_LABEL[a.rating] : ""}</strong><span className="kpi-sub">Signed {a.signedAt ? new Date(a.signedAt).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" }) : ""}</span></div>
    </div>
    <p className="kpi-comment">{a.comment}</p>
    {a.staffAcknowledgedAt ? <div className="kpi-response"><strong>{self ? "You acknowledged this" : "Acknowledged"} on {new Date(a.staffAcknowledgedAt).toLocaleDateString([], { day: "numeric", month: "long" })}</strong>{a.staffComment && <p>{a.staffComment}</p>}</div>
      : data.canAcknowledge ? <div className="kpi-ack">
        <label className="kpi-field"><span className="field-label">Your response (optional)</span><textarea className="text-input" rows={3} maxLength={5000} value={response} onChange={(e) => setResponse(e.target.value)} /></label>
        {error && <div className="form-error" role="alert">{error}</div>}
        <button type="button" className="primary-button" disabled={busy} onClick={() => void run(() => api(`/api/kpi/people/me/acknowledge`, { method: "POST", body: JSON.stringify({ period: data.period, comment: response || null }) }).then(() => window.dispatchEvent(new Event(KPI_CHANGED))), "Acknowledged.")}>I have read this appraisal</button>
      </div>
      : <p className="kpi-sub">Waiting for {data.user.displayName} to acknowledge.</p>}
    {data.canReopen && <div className="kpi-actions"><button type="button" className="soft-button" disabled={busy} onClick={() => { if (window.confirm("Reopen this appraisal? It goes back to draft and will need signing and acknowledging again.")) void run(() => put("reopen"), "Reopened as a draft."); }}><RotateCcw size={13} /> Reopen</button></div>}
    {error && !data.canAcknowledge && <div className="form-error" role="alert">{error}</div>}
  </section>;
}

function TargetsView() {
  const [roles, setRoles] = useState<TargetRole[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<TargetRole[]>("/api/kpi/targets").then(setRoles).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")), []);
  useEffect(() => { void load(); }, [load]);
  if (error) return <div className="form-error" role="alert">{error}</div>;
  if (!roles) return <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>;
  return <div className="kpi-targets">
    <p className="kpi-sub">Targets: percentages for rates, minutes for times (working minutes when incident SLA working hours are set). Weights decide how much each metric counts toward the advisory overall score. Changes apply to months not yet signed.</p>
    {roles.map((r) => <RoleTargets key={r.role} role={r} onSaved={load} />)}
  </div>;
}

function RoleTargets({ role, onSaved }: { role: TargetRole; onSaved: () => Promise<unknown> }) {
  const [rows, setRows] = useState(role.metrics);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  useEffect(() => setRows(role.metrics), [role.metrics]);
  const total = rows.filter((r) => r.enabled).reduce((s, r) => s + r.weight, 0);
  const save = async () => {
    setBusy(true); setMsg(""); setError("");
    try { await api("/api/kpi/targets", { method: "PUT", body: JSON.stringify({ role: role.role, metrics: rows.map(({ metric, target, weight, enabled }) => ({ metric, target, weight, enabled })) }) }); setMsg("Saved."); await onSaved(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); } finally { setBusy(false); }
  };
  return <section className="panel kpi-panel">
    <h3 className="kpi-h3">{role.label}</h3>
    <div className="kpi-table-wrap"><table className="kpi-table">
      <thead><tr><th>Scored</th><th>Metric</th><th>Target</th><th>Weight</th><th>Default</th></tr></thead>
      <tbody>{rows.map((r, i) => {
        const set = (patch: Partial<typeof r>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return <tr key={r.metric}>
          <td><input type="checkbox" checked={r.enabled} aria-label={`Score ${r.label}`} onChange={(e) => set({ enabled: e.target.checked })} /></td>
          <td><strong>{r.label}</strong><br /><small className="kpi-sub">{r.description}</small></td>
          <td><span className="kpi-input-unit"><input className="text-input" type="number" min={r.kind === "rate" ? 0 : 1} max={r.kind === "rate" ? 100 : undefined} value={r.target} onChange={(e) => set({ target: Number(e.target.value) })} aria-label={`Target for ${r.label}`} />{r.kind === "rate" ? "%" : "min"}</span></td>
          <td><input className="text-input kpi-weight" type="number" min={0} max={100} value={r.weight} onChange={(e) => set({ weight: Math.round(Number(e.target.value)) })} aria-label={`Weight for ${r.label}`} /></td>
          <td className="kpi-sub">{r.default.target}{r.kind === "rate" ? "%" : " min"} · {r.default.weight}</td>
        </tr>;
      })}</tbody>
    </table></div>
    <div className="kpi-actions"><span className="kpi-sub">Total weight of scored metrics: {total}</span>
      <button type="button" className="primary-button" disabled={busy} onClick={() => void save()}>Save {role.label.toLowerCase()} targets</button>
      {msg && <span className="kpi-saved" role="status">{msg}</span>}</div>
    {error && <div className="form-error" role="alert">{error}</div>}
  </section>;
}

/** Signed months of the year, with quarter and year averages. */
function YearHistoryPanel({ userId, year }: { userId: string; year: number }) {
  const [data, setData] = useState<YearHistory | null>(null);
  useEffect(() => { api<YearHistory>(`/api/kpi/people/${userId}/history?year=${year}`).then(setData).catch(() => setData(null)); }, [userId, year]);
  if (!data) return null;
  const month = (period: string) => new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)) - 1, 15)).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
  return <section className="panel kpi-panel">
    <h3 className="kpi-h3">{year} so far <small className="kpi-sub">(signed appraisals only)</small></h3>
    {!data.total.signedMonths ? <p className="kpi-sub">No signed appraisals in {year} yet.</p> : <>
      <div className="kpi-table-wrap"><table className="kpi-table kpi-year">
        <thead><tr><th><span className="sr-only">Measure</span></th>{data.months.map((m) => <th key={m.period}>{month(m.period)}</th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">Rating</th>{data.months.map((m) => <td key={m.period}>{m.signed ? <strong>{m.rating ?? "—"}</strong> : <span className="kpi-sub">—</span>}</td>)}</tr>
          <tr><th scope="row">Score</th>{data.months.map((m) => <td key={m.period}>{m.signed && m.overallScore !== null ? m.overallScore : <span className="kpi-sub">—</span>}</td>)}</tr>
        </tbody>
      </table></div>
      <dl className="kpi-counts">
        {data.quarters.map((q) => <div key={q.quarter}><dt>Q{q.quarter} average rating</dt><dd>{q.averageRating ?? "—"}</dd><span className="kpi-sub">{q.signedMonths ? `${q.signedMonths} month${q.signedMonths === 1 ? "" : "s"} signed${q.averageScore !== null ? ` · score ${q.averageScore}` : ""}` : "nothing signed"}</span></div>)}
        <div><dt>{year} average rating</dt><dd>{data.total.averageRating ?? "—"}</dd><span className="kpi-sub">{data.total.signedMonths} month{data.total.signedMonths === 1 ? "" : "s"} signed{data.total.averageScore !== null ? ` · score ${data.total.averageScore}` : ""}</span></div>
      </dl>
    </>}
  </section>;
}
