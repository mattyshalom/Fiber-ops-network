"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Check, Copy, KeyRound, LoaderCircle, Plus, RefreshCw, RotateCcw, Send, Trash2, Webhook, X } from "lucide-react";

/** Admin UI for outbound webhooks (/api/p5/webhooks*). Event names mirror lib/webhooks/events.ts. */
const EVENTS: Array<{ key: string; label: string }> = [
  { key: "degradation.thresholdCrossed", label: "A closure's degradation moves into a worse band (Warning, Critical, Fail)" },
  { key: "sla.riskElevated", label: "A customer's SLA risk increases (Low → Medium → High → Critical)" },
  { key: "otdr.faultDetected", label: "An uploaded OTDR trace finds faults" },
  { key: "project.closeoutReady", label: "A project's closeout has every gate resolved and all sign-offs" },
];
const STATUS_PILL: Record<string, string> = { DELIVERED: "ops-low", PENDING: "ops-medium", SENDING: "ops-medium", FAILED: "ops-critical" };

type Subscription = {
  id: string; url: string; description: string | null; events: string[]; secretHint: string; active: boolean;
  createdAt: string; last7Days: Record<string, number>;
};
type Delivery = {
  id: string; eventId: string; event: string; status: string; attempts: number; responseStatus: number | null; lastError: string | null;
  nextAttemptAt: string; lastAttemptAt: string | null; deliveredAt: string | null; createdAt: string;
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? "Request failed.");
  return data as T;
}

export function WebhooksWorkspace() {
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [revealed, setRevealed] = useState<{ id: string; secret: string } | null>(null);
  const [openLog, setOpenLog] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [logKey, setLogKey] = useState(0);

  const load = useCallback(async () => {
    setError("");
    setSubscriptions(await api<Subscription[]>("/api/p5/webhooks"));
  }, []);
  useEffect(() => { load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load webhooks.")).finally(() => setLoading(false)); }, [load]);

  async function run(id: string, action: () => Promise<void>) {
    setBusyId(id); setError(""); setNotice("");
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : "Action failed."); } finally { setBusyId(null); }
  }

  const sendTest = (s: Subscription) => run(s.id, async () => {
    const result = await api<{ status: string; responseStatus: number | null; lastError: string | null }>(`/api/p5/webhooks/${s.id}/test`, { method: "POST" });
    setNotice(result.status === "DELIVERED"
      ? `Test delivered to ${host(s.url)} (HTTP ${result.responseStatus}).`
      : `Test not delivered yet: ${result.lastError ?? "no response"}. It will be retried automatically.`);
    await load();
    setLogKey((k) => k + 1); // refresh an open delivery log
  });
  const toggle = (s: Subscription) => run(s.id, async () => { await api(`/api/p5/webhooks/${s.id}`, { method: "PATCH", body: JSON.stringify({ active: !s.active }) }); await load(); });
  const rotate = (s: Subscription) => {
    if (!window.confirm(`Rotate the signing secret for ${host(s.url)}? The current secret stops working immediately, so update the receiving system straight away.`)) return;
    void run(s.id, async () => { const r = await api<{ secret: string }>(`/api/p5/webhooks/${s.id}/rotate`, { method: "POST" }); setRevealed({ id: s.id, secret: r.secret }); await load(); });
  };
  const remove = (s: Subscription) => {
    if (!window.confirm(`Delete the webhook to ${host(s.url)}? Its delivery history is deleted too.`)) return;
    void run(s.id, async () => { await api(`/api/p5/webhooks/${s.id}`, { method: "DELETE" }); if (revealed?.id === s.id) setRevealed(null); await load(); });
  };

  return <div className="operations-overview webhooks-workspace">
    <div className="section-heading">
      <div>
        <span className="eyebrow">INTEGRATIONS</span>
        <h1>Webhooks</h1>
        <p>Send signed notifications to your CRM, billing or ticketing system when network events happen.</p>
      </div>
      <div className="health-actions">
        <button type="button" className="soft-button" onClick={() => { setLoading(true); load().catch((e) => setError(e instanceof Error ? e.message : "Unable to refresh.")).finally(() => setLoading(false)); }} disabled={loading}><RefreshCw size={14} /> Refresh</button>
        {!creating && <button type="button" className="primary-button" onClick={() => setCreating(true)}><Plus size={14} /> Add webhook</button>}
      </div>
    </div>

    {error && <div className="error-banner ops-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {notice && <div className="panel wh-notice" role="status"><Check size={14} />{notice}<button type="button" className="icon-button small" aria-label="Dismiss" onClick={() => setNotice("")}><X size={13} /></button></div>}
    {revealed && <SecretReveal secret={revealed.secret} onDone={() => setRevealed(null)} />}
    {creating && <CreateForm onCancel={() => setCreating(false)} onCreated={async (secret, id) => { setCreating(false); setRevealed({ id, secret }); await load(); }} />}

    {loading && !subscriptions.length ? <div className="panel ops-loading"><LoaderCircle size={17} className="spin" /> Loading webhooks…</div>
      : !subscriptions.length && !creating ? <div className="panel ops-empty">No webhooks yet. Add one to start sending events.</div>
      : <ul className="wh-list">
        {subscriptions.map((s) => <li key={s.id} className={`panel wh-card ${s.active ? "" : "wh-disabled"}`}>
          <div className="wh-card-head">
            <span className="wh-icon"><Webhook size={16} /></span>
            <div className="wh-card-title">
              <strong>{s.url}</strong>
              <span>{s.description || "No description"} · secret whsec_…{s.secretHint}</span>
            </div>
            <span className={`ops-pill ${s.active ? "ops-low" : ""}`}>{s.active ? "Active" : "Disabled"}</span>
          </div>
          <div className="wh-events">{s.events.map((e) => <code key={e}>{e}</code>)}</div>
          <div className="wh-stats">
            <span>Last 7 days:</span>
            {["DELIVERED", "PENDING", "FAILED"].map((k) => <span key={k}><span className={`ops-pill ${STATUS_PILL[k]}`}>{k.toLowerCase()}</span> {s.last7Days[k] ?? 0}</span>)}
          </div>
          <div className="wh-actions">
            <button type="button" className="soft-button" disabled={busyId === s.id || !s.active} onClick={() => void sendTest(s)}><Send size={14} /> Send test</button>
            <button type="button" className="soft-button" disabled={busyId === s.id} onClick={() => setOpenLog(openLog === s.id ? null : s.id)} aria-expanded={openLog === s.id}>Deliveries</button>
            <button type="button" className="soft-button" disabled={busyId === s.id} onClick={() => void toggle(s)}>{s.active ? "Disable" : "Enable"}</button>
            <button type="button" className="soft-button" disabled={busyId === s.id} onClick={() => rotate(s)}><KeyRound size={14} /> Rotate secret</button>
            <button type="button" className="soft-button danger-action" disabled={busyId === s.id} onClick={() => remove(s)}><Trash2 size={14} /> Delete</button>
            {busyId === s.id && <LoaderCircle size={14} className="spin" />}
          </div>
          {openLog === s.id && <DeliveryLog key={logKey} subscriptionId={s.id} onChanged={load} />}
        </li>)}
      </ul>}

    <section className="panel wh-help" aria-label="Verifying deliveries">
      <div className="ops-panel-heading"><div><span className="eyebrow">FOR THE RECEIVING SYSTEM</span><h2>Verifying a delivery</h2></div></div>
      <p>Each delivery is an HTTPS <code>POST</code> of JSON <code>{"{ id, event, organizationId, createdAt, data }"}</code> with headers <code>X-FiberOps-Event</code>, <code>X-FiberOps-Event-Id</code>, <code>X-FiberOps-Delivery</code> and <code>X-FiberOps-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>.</p>
      <p>Compute HMAC-SHA256 of <code>&lt;t&gt;.&lt;raw body&gt;</code> with the secret, compare it to <code>v1</code> in constant time, and reject timestamps more than 5 minutes old. Reply with a 2xx within 5 seconds; anything else is retried after 5 s, 15 s, 45 s and 2 min, then marked failed. Retries keep the same event id — use it to ignore duplicates.</p>
    </section>
  </div>;
}

function CreateForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: (secret: string, id: string) => Promise<void> }) {
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>(EVENTS.map((e) => e.key));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const created = await api<{ id: string; secret: string }>("/api/p5/webhooks", { method: "POST", body: JSON.stringify({ url, events, description: description || undefined }) });
      await onCreated(created.secret, created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to add the webhook.");
    } finally {
      setBusy(false);
    }
  }
  return <form className="panel ops-panel wh-form" onSubmit={submit}>
    <div className="ops-panel-heading"><div><span className="eyebrow">NEW WEBHOOK</span><h2>Add a webhook</h2></div></div>
    <label className="field-label" htmlFor="wh-url">Endpoint URL (https)</label>
    <input id="wh-url" className="text-input" type="url" required placeholder="https://crm.example.com/webhooks/fiberops" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} />
    <label className="field-label" htmlFor="wh-desc">Description (optional)</label>
    <input id="wh-desc" className="text-input" maxLength={200} placeholder="e.g. Zoho CRM – outage tickets" value={description} onChange={(e) => setDescription(e.target.value)} disabled={busy} />
    <fieldset className="wh-event-picker" disabled={busy}>
      <legend className="field-label">Events</legend>
      {EVENTS.map((e) => <label key={e.key}>
        <input type="checkbox" checked={events.includes(e.key)} onChange={(ev) => setEvents((cur) => ev.target.checked ? [...cur, e.key] : cur.filter((k) => k !== e.key))} />
        <span><code>{e.key}</code><small>{e.label}</small></span>
      </label>)}
    </fieldset>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="wh-actions">
      <button type="submit" className="primary-button" disabled={busy || !url || !events.length}>{busy ? <LoaderCircle size={14} className="spin" /> : <Plus size={14} />} Add webhook</button>
      <button type="button" className="soft-button" onClick={onCancel} disabled={busy}>Cancel</button>
    </div>
  </form>;
}

function SecretReveal({ secret, onDone }: { secret: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return <section className="panel wh-secret" aria-label="Signing secret">
    <div><KeyRound size={16} /><strong>Signing secret — copy it now</strong></div>
    <p>This is the only time it is shown. Store it in the receiving system to verify the <code>X-FiberOps-Signature</code> header. If it is lost, rotate it.</p>
    <div className="wh-secret-row">
      <code className="wh-secret-value">{secret}</code>
      <button type="button" className="soft-button" onClick={() => { void navigator.clipboard?.writeText(secret).then(() => setCopied(true)); }}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}</button>
      <button type="button" className="primary-button" onClick={onDone}>I have stored it</button>
    </div>
  </section>;
}

function DeliveryLog({ subscriptionId, onChanged }: { subscriptionId: string; onChanged: () => Promise<void> }) {
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => api<Delivery[]>(`/api/p5/webhooks/${subscriptionId}/deliveries`).then(setRows).catch((e) => setError(e instanceof Error ? e.message : "Unable to load deliveries.")), [subscriptionId]);
  useEffect(() => { void load(); }, [load]);
  async function redeliver(id: string) {
    setBusy(id); setError("");
    try { await api(`/api/p5/webhooks/deliveries/${id}/redeliver`, { method: "POST" }); await load(); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to redeliver."); }
    finally { setBusy(null); }
  }
  if (error) return <div className="form-error" role="alert">{error}</div>;
  if (!rows) return <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading deliveries…</div>;
  if (!rows.length) return <div className="ops-empty">No deliveries yet.</div>;
  return <div className="table-wrap wh-log">
    <table className="data-table">
      <thead><tr><th>Queued</th><th>Event</th><th>Status</th><th className="num">Attempts</th><th>Response</th><th /></tr></thead>
      <tbody>{rows.map((d) => <tr key={d.id}>
        <td>{new Date(d.createdAt).toLocaleString()}</td>
        <td><code>{d.event}</code></td>
        <td><span className={`ops-pill ${STATUS_PILL[d.status] ?? ""}`}>{d.status.toLowerCase()}</span>{d.status === "PENDING" && d.attempts > 0 && <small className="wh-next"> retry {new Date(d.nextAttemptAt).toLocaleTimeString()}</small>}</td>
        <td className="num">{d.attempts}</td>
        <td>{d.responseStatus ? `HTTP ${d.responseStatus}` : ""}{d.lastError && <small className="wh-error">{d.lastError}</small>}</td>
        <td>{(d.status === "FAILED" || d.status === "DELIVERED") && <button type="button" className="text-action" disabled={busy === d.id} onClick={() => void redeliver(d.id)}><RotateCcw size={12} /> Send again</button>}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

const host = (raw: string) => { try { return new URL(raw).host; } catch { return raw; } };
