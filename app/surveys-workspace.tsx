"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, Check, ClipboardList, Crosshair, LoaderCircle, MapPin, RefreshCw, Send } from "lucide-react";
import type { NetworkAsset } from "@/app/map-canvas";
import { canEditTopology, canReviewSurveys } from "@/lib/roles";

type Assignee = { id: string; displayName: string; role: string };
type SurveyStatus = "ASSIGNED" | "IN_PROGRESS" | "SUBMITTED" | "VERIFIED" | "NEEDS_ATTENTION";
type AssetCondition = "GOOD" | "MINOR_ISSUE" | "MAJOR_ISSUE" | "INACCESSIBLE" | "NOT_FOUND";
type Survey = {
  id: string;
  title: string;
  status: SurveyStatus;
  condition: AssetCondition | null;
  observations: string | null;
  reviewNote: string | null;
  observedLatitude: number | null;
  observedLongitude: number | null;
  accuracyMeters: number | null;
  version: number;
  updatedAt: string;
  assignedToId: string | null;
  asset: { id: string; code: string; name: string; type: string; status: string };
  assignedTo: Assignee | null;
  createdBy: Assignee | null;
  reviewedBy: Assignee | null;
};
type Props = {
  assets: NetworkAsset[];
  currentUserId: string;
  role: string;
  initialAssetId: string | null;
};
type Location = { latitude: number | null; longitude: number | null; accuracy: number | null };

const conditions: { value: AssetCondition; label: string }[] = [
  { value: "GOOD", label: "Good" },
  { value: "MINOR_ISSUE", label: "Minor issue" },
  { value: "MAJOR_ISSUE", label: "Major issue" },
  { value: "INACCESSIBLE", label: "Inaccessible" },
  { value: "NOT_FOUND", label: "Not found" },
];
const statuses: { value: SurveyStatus; label: string }[] = [
  { value: "ASSIGNED", label: "Assigned" },
  { value: "IN_PROGRESS", label: "In progress" },
  { value: "SUBMITTED", label: "Submitted" },
  { value: "VERIFIED", label: "Verified" },
  { value: "NEEDS_ATTENTION", label: "Needs attention" },
];

export function SurveysWorkspace({ assets, currentUserId, role, initialAssetId }: Props) {
  const [surveys, setSurveys] = useState<Survey[]>([]);
  const [assignees, setAssignees] = useState<Assignee[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [assetId, setAssetId] = useState(initialAssetId ?? "");
  const [assigneeId, setAssigneeId] = useState(currentUserId);
  const [title, setTitle] = useState("");
  const [condition, setCondition] = useState<AssetCondition | "">("");
  const [observations, setObservations] = useState("");
  const [location, setLocation] = useState<Location>({ latitude: null, longitude: null, accuracy: null });
  const [reviewNote, setReviewNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const selectedSurvey = surveys.find((survey) => survey.id === selectedId) ?? null;
  const visibleSurveys = useMemo(
    () => surveys.filter((survey) => filter === "ALL" || survey.status === filter),
    [filter, surveys],
  );

  const reload = useCallback(async () => {
    setError("");
    const response = await fetch("/api/surveys");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? "Unable to load surveys.");
    setSurveys(data.surveys);
    setAssignees(data.assignees);
    setSelectedId((current) => data.surveys.some((survey: Survey) => survey.id === current)
      ? current
      : data.surveys[0]?.id ?? "");
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/surveys").then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to load surveys.");
      if (!active) return;
      setSurveys(data.surveys);
      setAssignees(data.assignees);
      setSelectedId(data.surveys[0]?.id ?? "");
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load surveys.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setAssetId(initialAssetId ?? "");
  }, [initialAssetId]);

  useEffect(() => {
    if (!selectedSurvey) {
      setCondition("");
      setObservations("");
      setLocation({ latitude: null, longitude: null, accuracy: null });
      setReviewNote("");
      return;
    }
    setCondition(selectedSurvey.condition ?? "");
    setObservations(selectedSurvey.observations ?? "");
    setLocation({
      latitude: selectedSurvey.observedLatitude,
      longitude: selectedSurvey.observedLongitude,
      accuracy: selectedSurvey.accuracyMeters,
    });
    setReviewNote(selectedSurvey.reviewNote ?? "");
  }, [selectedSurvey]);

  async function createSurvey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/surveys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assetId, assignedToId: assigneeId, title }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to create survey.");
      setTitle("");
      setNotice("Survey assigned.");
      await reload();
      setSelectedId(data.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create survey.");
    } finally {
      setSaving(false);
    }
  }

  async function updateSurvey(action: "START" | "SAVE" | "SUBMIT" | "VERIFY" | "NEEDS_ATTENTION") {
    if (!selectedSurvey) return;
    setSaving(true);
    setError("");
    setNotice("");
    const body: Record<string, string | number | null> = { action, version: selectedSurvey.version };
    if (action === "SAVE" || action === "SUBMIT") {
      body.condition = condition || null;
      body.observations = observations.trim() || null;
      body.observedLatitude = location.latitude;
      body.observedLongitude = location.longitude;
      body.accuracyMeters = location.accuracy;
    }
    if (action === "VERIFY" || action === "NEEDS_ATTENTION") body.reviewNote = reviewNote.trim() || null;
    try {
      const response = await fetch(`/api/surveys/${selectedSurvey.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to update survey.");
      setSurveys((current) => current.map((survey) => survey.id === data.id ? data : survey));
      setNotice(action === "START" ? "Survey started." : action === "SAVE" ? "Survey saved." : action === "SUBMIT" ? "Survey submitted for review." : action === "VERIFY" ? "Survey verified." : "Survey returned for attention.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update survey.");
    } finally {
      setSaving(false);
    }
  }

  function captureLocation() {
    setError("");
    setNotice("");
    if (!navigator.geolocation) {
      setError("This browser does not support location capture.");
      return;
    }
    setCapturing(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocation({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
        });
        setCapturing(false);
      },
      (reason) => {
        setError(reason.code === reason.PERMISSION_DENIED
          ? "Location permission was denied. Allow location access in your browser settings and try again."
          : reason.code === reason.POSITION_UNAVAILABLE
            ? "Your current location is unavailable. Move to an area with GPS reception and retry."
            : "Location capture timed out. Try again outdoors or near a window.");
        setCapturing(false);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 25_000 },
    );
  }

  const canCreate = canEditTopology(role);
  const canReview = canReviewSurveys(role);
  const isAssignee = selectedSurvey?.assignedToId === currentUserId;
  const canWork = isAssignee && (selectedSurvey?.status === "IN_PROGRESS" || selectedSurvey?.status === "NEEDS_ATTENTION");
  const canDecide = canReview && selectedSurvey?.status === "SUBMITTED";

  return <div className="surveys-page">
    <div className="section-heading">
      <div><span className="eyebrow">FIELD OPERATIONS</span><h1>Surveys & fieldwork</h1><p>Assign asset checks, capture field observations and GPS, then record a review decision.</p></div>
      <button type="button" className="soft-button" onClick={() => { setLoading(true); reload().catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to refresh surveys.")).finally(() => setLoading(false)); }} disabled={loading}><RefreshCw size={14} /> Refresh</button>
    </div>

    {error && <div className="error-banner survey-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {notice && <div className="survey-notice" role="status"><Check size={15} />{notice}</div>}

    {canCreate && <form className="survey-create-panel panel" onSubmit={createSurvey}>
      <div className="survey-panel-title"><ClipboardList size={16} /><div><strong>Assign an asset survey</strong><span>Choose an asset and an organization user to complete the field check.</span></div></div>
      <div className="survey-create-fields">
        <label><span className="field-label">Asset</span><select className="select-input" value={assetId} onChange={(event) => setAssetId(event.target.value)} required><option value="">Select an asset</option>{assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.code} · {asset.name}</option>)}</select></label>
        <label><span className="field-label">Assignee</span><select className="select-input" value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)} required><option value="">Select an assignee</option>{assignees.map((assignee) => <option key={assignee.id} value={assignee.id}>{assignee.displayName} · {humanize(assignee.role)}</option>)}</select></label>
        <label><span className="field-label">Survey title</span><input className="text-input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Verify cabinet condition" minLength={3} maxLength={120} required /></label>
        <button className="primary-button" type="submit" disabled={saving || !assetId || !assigneeId}>{saving ? "Assigning…" : "Assign survey"}</button>
      </div>
    </form>}

    <div className="survey-workspace-grid">
      <section className="survey-list-panel panel">
        <div className="survey-list-header"><div><strong>Survey queue</strong><span>{surveys.length} total</span></div><select className="select-input compact" aria-label="Filter surveys by status" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="ALL">All statuses</option>{statuses.map((status) => <option value={status.value} key={status.value}>{status.label}</option>)}</select></div>
        {loading ? <div className="empty-state"><LoaderCircle size={17} className="spin" /> Loading surveys…</div> : visibleSurveys.length === 0 ? <div className="empty-state">{surveys.length ? "No surveys match this status." : "No surveys yet. Assign an asset survey to begin."}</div> : <ul className="survey-list">
          {visibleSurveys.map((survey) => <li key={survey.id}>
            <button type="button" className={`survey-list-item ${survey.id === selectedId ? "selected" : ""}`} onClick={() => setSelectedId(survey.id)}>
              <span className={`survey-status status-${survey.status.toLowerCase()}`}>{humanize(survey.status)}</span>
              <strong>{survey.asset.code} · {survey.title}</strong>
              <span>{survey.asset.name}</span>
              <small>{survey.assignedTo?.displayName ?? "Unassigned"} · Updated {formatDate(survey.updatedAt)}</small>
            </button>
          </li>)}
        </ul>}
      </section>

      <section className="survey-detail-panel panel">
        {!selectedSurvey ? <div className="empty-state survey-empty"><ClipboardList size={22} />Select a survey to see its details and available actions.</div> : <>
          <div className="survey-detail-heading"><div><span className="eyebrow">{selectedSurvey.asset.type} · {selectedSurvey.asset.code}</span><h2>{selectedSurvey.title}</h2><p>{selectedSurvey.asset.name} · Assigned to {selectedSurvey.assignedTo?.displayName ?? "unassigned"}</p></div><span className={`survey-status status-${selectedSurvey.status.toLowerCase()}`}>{humanize(selectedSurvey.status)}</span></div>
          {selectedSurvey.status === "ASSIGNED" && isAssignee && <div className="survey-action-row"><button className="primary-button" type="button" onClick={() => updateSurvey("START")} disabled={saving}><Check size={14} /> Start field survey</button></div>}
          {(canWork || selectedSurvey.status === "SUBMITTED" || selectedSurvey.status === "VERIFIED") && <div className="survey-observation">
            <label><span className="field-label">Observed condition</span><select className="select-input" value={condition} onChange={(event) => setCondition(event.target.value as AssetCondition | "")} disabled={!canWork}><option value="">Select condition</option>{conditions.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
            <label><span className="field-label">Field observations</span><textarea className="text-input survey-textarea" value={observations} onChange={(event) => setObservations(event.target.value)} maxLength={5000} placeholder="Describe the asset condition, access issues, or work required." disabled={!canWork} /></label>
            <div className="survey-location">
              <div><span className="field-label">GPS location <small>(optional)</small></span>{location.latitude === null || location.longitude === null
                ? <span className="survey-location-value">No GPS location captured</span>
                : <span className="survey-location-value"><MapPin size={13} />{location.latitude.toFixed(6)}, {location.longitude.toFixed(6)}{location.accuracy === null ? "" : ` · ±${Math.round(location.accuracy)} m`}</span>}</div>
              {canWork && <button className="soft-button" type="button" onClick={captureLocation} disabled={capturing}><Crosshair size={14} />{capturing ? "Capturing…" : "Capture GPS"}</button>}
            </div>
            {canWork && <div className="survey-action-row"><button className="soft-button" type="button" onClick={() => updateSurvey("SAVE")} disabled={saving}>Save draft</button><button className="primary-button" type="button" onClick={() => updateSurvey("SUBMIT")} disabled={saving}><Send size={14} /> Submit for review</button></div>}
          </div>}
          {selectedSurvey.reviewNote && <div className="survey-review-note"><strong>Review note</strong><p>{selectedSurvey.reviewNote}</p><small>{selectedSurvey.reviewedBy?.displayName ?? "Reviewer"} · {selectedSurvey.reviewedBy ? humanize(selectedSurvey.reviewedBy.role) : ""}</small></div>}
          {canDecide && <div className="survey-review-panel"><label><span className="field-label">Reviewer note</span><textarea className="text-input survey-textarea" value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} maxLength={2000} placeholder="Required when returning a survey for attention." /></label><div className="survey-action-row"><button className="soft-button" type="button" onClick={() => updateSurvey("NEEDS_ATTENTION")} disabled={saving || reviewNote.trim().length < 3}>Needs attention</button><button className="primary-button" type="button" onClick={() => updateSurvey("VERIFY")} disabled={saving}><Check size={14} /> Verify survey</button></div></div>}
          <div className="survey-metadata"><span>Created by {selectedSurvey.createdBy?.displayName ?? "Former user"}</span><span>Revision {selectedSurvey.version}</span></div>
        </>}
      </section>
    </div>
  </div>;
}

function humanize(value: string) {
  return value.toLowerCase().split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" });
}
