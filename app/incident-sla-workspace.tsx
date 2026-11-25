"use client";

import { incidentRef } from "@/lib/incident-ref";
import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Check, Clock3, LoaderCircle, Save } from "lucide-react";
import type { IncidentSeverity, IncidentSlaTier } from "@prisma/client";
import { incidentSlaTiers } from "@/lib/incident-sla";

const severityRows: { value: IncidentSeverity; label: string }[] = [
  { value: "CRITICAL", label: "Critical" },
  { value: "HIGH", label: "High" },
  { value: "MEDIUM", label: "Medium" },
  { value: "LOW", label: "Low" },
];
const dayRows = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 0, label: "Sun" },
];
const tierRows = Object.entries(incidentSlaTiers) as [IncidentSlaTier, (typeof incidentSlaTiers)[IncidentSlaTier]][];

type TargetRow = { severity: IncidentSeverity; tier: IncidentSlaTier | null; targetMinutes: number | null };
type PolicyForm = {
  enabled: boolean;
  timeZone: string;
  workingDays: number[];
  startTime: string;
  endTime: string;
  targets: TargetRow[];
};
type DeliveryNotification = {
  id: string;
  channel: string;
  status: string;
  createdAt: string;
  lastSentAt: string | null;
  incident: { title: string; asset: { code: string } | null; device: { name: string } | null };
  recipient: { displayName: string };
};
type DeliveryState = {
  twilioConfigured: boolean | null;
  emailProviderConfigured: boolean;
  repeatIntervalMinutes: number;
  workerHeartbeatAt: string | null;
  recentNotifications: DeliveryNotification[];
};
const emptyForm: PolicyForm = {
  enabled: false,
  timeZone: "",
  workingDays: [],
  startTime: "",
  endTime: "",
  targets: severityRows.map(({ value }) => ({ severity: value, tier: null, targetMinutes: null })),
};

export function IncidentSlaWorkspace() {
  const [form, setForm] = useState<PolicyForm>(emptyForm);
  const [delivery, setDelivery] = useState<DeliveryState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/incident-sla")
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Unable to load incident SLA settings.");
        if (active) setForm({
          enabled: data.enabled,
          timeZone: data.timeZone,
          workingDays: data.workingDays,
          startTime: data.startTime,
          endTime: data.endTime,
          targets: data.targets,
        });
        if (active) setDelivery(data.delivery);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Unable to load incident SLA settings.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  function updateTarget(severity: IncidentSeverity, patch: Partial<TargetRow>) {
    setForm((current) => ({
      ...current,
      targets: current.targets.map((target) => target.severity === severity ? { ...target, ...patch } : target),
    }));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/incident-sla", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to save incident SLA settings.");
      setForm({
        enabled: data.enabled,
        timeZone: data.timeZone,
        workingDays: data.workingDays,
        startTime: data.startTime,
        endTime: data.endTime,
        targets: data.targets,
      });
      setNotice(data.enabled ? "SLA timers are active. Overdue incidents will appear on the operations overview." : "Settings saved. SLA timers remain inactive.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save incident SLA settings.");
    } finally {
      setSaving(false);
    }
  }

  return <div className="incident-sla-page">
    <div className="section-heading">
      <div><span className="eyebrow">ADMINISTRATION</span><h1>Incident SLA targets</h1><p>Configure end-to-end working-hour targets. Dashboard warnings and configured WhatsApp alerts (Twilio or Meta Cloud API) are supported; email remains queued until a provider is selected.</p></div>
    </div>

    {error && <div className="error-banner incident-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {notice && <div className="incident-notice" role="status"><Check size={15} />{notice}</div>}

    {loading ? <div className="panel ops-loading"><LoaderCircle size={17} className="spin" /> Loading SLA settings…</div> : <form className="panel incident-sla-form" onSubmit={save}>
      <div className="incident-sla-status">
        <div className="incident-panel-title"><Clock3 size={17} /><div><strong>End-to-end incident clock</strong><span>Starts when Customer Support opens a ticket and stops when Support confirms service and closes it.</span></div></div>
        <label className="incident-sla-enable"><input type="checkbox" checked={form.enabled} onChange={(event) => setForm((current) => ({ ...current, enabled: event.target.checked }))} disabled={saving} /><span>Enable SLA timers</span></label>
      </div>

      <section className="incident-sla-section">
        <div className="incident-sla-section-heading"><div><h2>Business hours</h2><p>Choose the organization schedule used to count target time.</p></div></div>
        <div className="incident-sla-schedule">
          <label><span className="field-label">IANA time zone</span><input className="text-input" value={form.timeZone} onChange={(event) => setForm((current) => ({ ...current, timeZone: event.target.value }))} placeholder="e.g. Africa/Lagos" autoComplete="off" disabled={saving} /></label>
          <label><span className="field-label">Workday starts</span><input className="text-input" type="time" value={form.startTime} onChange={(event) => setForm((current) => ({ ...current, startTime: event.target.value }))} disabled={saving} /></label>
          <label><span className="field-label">Workday ends</span><input className="text-input" type="time" value={form.endTime} onChange={(event) => setForm((current) => ({ ...current, endTime: event.target.value }))} disabled={saving} /></label>
        </div>
        <fieldset className="incident-sla-days">
          <legend className="field-label">Working days</legend>
          <div>{dayRows.map(({ value, label }) => <label key={value}><input type="checkbox" checked={form.workingDays.includes(value)} onChange={() => setForm((current) => ({
            ...current,
            workingDays: current.workingDays.includes(value)
              ? current.workingDays.filter((day) => day !== value)
              : [...current.workingDays, value],
          }))} disabled={saving} /><span>{label}</span></label>)}</div>
        </fieldset>
        <p className="incident-sla-footnote">Public holidays are not excluded in this version; selected working days repeat every week.</p>
      </section>

      <section className="incident-sla-section">
        <div className="incident-sla-section-heading"><div><h2>Severity mapping</h2><p>Each target profile can be mapped to one severity. Values are editable in working hours.</p></div></div>
        <div className="incident-sla-target-head"><span>Severity</span><span>Target profile</span><span>Target (working hours)</span></div>
        <div className="incident-sla-targets">{severityRows.map(({ value, label }) => {
          const target = form.targets.find(({ severity }) => severity === value) ?? { severity: value, tier: null, targetMinutes: null };
          return <div className="incident-sla-target-row" key={value}>
            <strong>{label}</strong>
            <select className="select-input" aria-label={`${label} target profile`} value={target.tier ?? ""} onChange={(event) => {
              const tier = (event.target.value || null) as IncidentSlaTier | null;
              const preset = tier ? incidentSlaTiers[tier].defaultMinutes : null;
              updateTarget(value, { tier, targetMinutes: tier === target.tier ? target.targetMinutes : preset });
            }} disabled={saving}>
              <option value="">No target</option>
              {tierRows.map(([tier, profile]) => <option key={tier} value={tier}>{profile.label} · {profile.defaultMinutes / 60}h default</option>)}
            </select>
            <input className="text-input" type="number" min="0.25" max="8760" step="0.25" aria-label={`${label} target in working hours`} value={target.targetMinutes === null ? "" : target.targetMinutes / 60} onChange={(event) => {
              const hours = event.target.value === "" ? null : Number(event.target.value);
              updateTarget(value, { targetMinutes: hours === null || !Number.isFinite(hours) ? null : Math.round(hours * 60) });
            }} disabled={saving || !target.tier} />
          </div>;
        })}</div>
        <p className="incident-sla-footnote">Provided defaults: Total downtime 24h, Minor 9h, Basic support 6h. Choose which severities each profile covers; at least one mapping is required to enable timers.</p>
      </section>

      <div className="incident-sla-actions">
        <span>{form.enabled ? "Enabled policy changes apply to open incidents immediately." : "Timers are inactive until you complete the schedule, map a target, and enable the policy."}</span>
        <button className="primary-button" type="submit" disabled={saving}>{saving ? <><LoaderCircle size={14} className="spin" /> Saving…</> : <><Save size={14} /> Save SLA settings</>}</button>
      </div>
    </form>}

    {delivery && <section className="panel incident-sla-delivery">
      <div className="incident-sla-section-heading"><div><h2>Notification delivery</h2><p>Repeat cadence: every {delivery.repeatIntervalMinutes % 60 === 0 ? `${delivery.repeatIntervalMinutes / 60} hour${delivery.repeatIntervalMinutes === 60 ? "" : "s"}` : `${delivery.repeatIntervalMinutes} minutes`} until the incident is closed.</p></div></div>
      <div className="incident-sla-delivery-grid">
        <article><strong>WhatsApp (Twilio or Meta)</strong><span className={delivery.twilioConfigured === null ? "delivery-pending" : delivery.twilioConfigured ? "delivery-ready" : "delivery-pending"}>{delivery.twilioConfigured === null ? "Not checked by worker yet" : delivery.twilioConfigured ? "Sender and template configured" : "Sender credentials/template missing"}</span><small>Provider is chosen with WHATSAPP_PROVIDER. Sends only to opted-in staff with a saved E.164 number and an approved template.</small></article>
        <article><strong>Email</strong><span className={delivery.emailProviderConfigured ? "delivery-ready" : "delivery-pending"}>{delivery.emailProviderConfigured ? "Provider configured" : "Provider not selected"}</span><small>Email alerts queue but are not sent until an email provider is selected and wired.</small></article>
        <article><strong>Background worker</strong><span className={delivery.workerHeartbeatAt && Date.now() - new Date(delivery.workerHeartbeatAt).getTime() < 3 * 60_000 ? "delivery-ready" : "delivery-pending"}>
          {delivery.workerHeartbeatAt ? `Last seen ${new Date(delivery.workerHeartbeatAt).toLocaleString()}` : "No heartbeat received"}
        </span><small>Docker Compose starts the worker. In local dev, run <code>npm run sla-notification-worker</code> separately.</small></article>
      </div>
      <p className="incident-sla-footnote">Set WhatsApp provider credentials in local environment configuration; secrets and recipient numbers are never shown in this status panel.</p>
      <div className="incident-sla-notifications">
        <strong>Recent alert queue</strong>
        {delivery.recentNotifications.length ? <ul>{delivery.recentNotifications.map((notification) => <li key={notification.id}>
          <span>{incidentRef(notification.incident)} · {notification.incident.title}</span>
          <span>{notification.recipient.displayName} · {notification.channel} · {notification.status.replaceAll("_", " ").toLowerCase()}</span>
          <small>{notification.lastSentAt ? `Last sent ${new Date(notification.lastSentAt).toLocaleString()}` : `Queued ${new Date(notification.createdAt).toLocaleString()}`}</small>
        </li>)}</ul> : <p className="incident-sla-footnote">No SLA alert records yet.</p>}
      </div>
    </section>}
  </div>;
}
