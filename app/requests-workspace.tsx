"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Copy, ExternalLink, KeyRound, LoaderCircle, Plus, Settings, UserPlus } from "lucide-react";

/**
 * Connection requests (docs/p10-requests.md): new customers from the sign-up
 * page or entered by staff, through survey and installation to a subscriber.
 * Support, supervisors and administrators run every request; engineers see the
 * jobs assigned to them and record the survey and the installation.
 */

type Stage = "NEW" | "SURVEY" | "INSTALL" | "DONE" | "LOST";
type Row = { id: string; source: string; stage: Stage; stageChangedAt: string; name: string; phone: string; address: string; nearestMeters: number | null; surveyResult: string | null; surveyAt: string | null; installAt: string | null; createdAt: string; lostReason: string | null; paymentRequestedAt: string | null; paidAt: string | null;
  plan: { name: string } | null; owner: { displayName: string } | null; surveyor: { id: string; displayName: string } | null; installer: { id: string; displayName: string } | null };
type Fat = { id: string; code: string; name: string; meters: number; capacity: number | null; used: number; reserved: number; free: number | null };
type Detail = Row & { email: string | null; latitude: number | null; longitude: number | null; whatsappOptIn: boolean; message: string | null; surveyNotes: string | null; dropMeters: number | null; portNumber: number | null; ontSerial: string | null; installedAt: string | null;
  plan: { id: string; name: string; downloadKbps: number; priceKobo: number } | null; owner: { id: string; displayName: string } | null; fat: { id: string; code: string; name: string } | null;
  customer: { id: string; accountRef: string } | null; subscription: { id: string; username: string | null; status: string; paidUntil: string | null } | null;
  events: Array<{ id: string; kind: string; fromStage: string | null; toStage: string | null; note: string | null; at: string; actor: { displayName: string } | null }>;
  nearby: Fat[]; coverageMeters: number; staff: Array<{ id: string; displayName: string; role: string }>; plans: Array<{ id: string; name: string; priceKobo: number }>; routers: Array<{ id: string; name: string }>;
  manager: boolean; me: string; password?: string; username?: string; link?: string; account?: { bankName: string | null; accountNumber: string | null; accountName: string | null };
  paymentRequestedAt: string | null; paidAt: string | null;
  payment: { dueKobo: number; feeKobo: number; balanceKobo: number; outstandingKobo: number; paid: boolean } | null;
  paymentSettings: { installFeeKobo: number; firstMonthUpfront: boolean; payBeforeInstall: boolean } };

const STAGE: Record<Stage, { label: string; tone: string }> = { NEW: { label: "New", tone: "tone-none" }, SURVEY: { label: "Survey", tone: "tone-warn" }, INSTALL: { label: "Install", tone: "tone-warn" }, DONE: { label: "Connected", tone: "tone-ok" }, LOST: { label: "Lost", tone: "tone-bad" } };
const LOST_REASONS = ["Not feasible", "No response", "Too expensive", "Chose another provider", "Duplicate", "Other"];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const naira = (kobo: number) => `${kobo < 0 ? "−" : ""}₦${(Math.abs(kobo) / 100).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
/** datetime-local value ↔ ISO */
const toLocalInput = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export function RequestsWorkspace() {
  const [stage, setStage] = useState<Stage | "">("");
  const [q, setQ] = useState("");
  const [mine, setMine] = useState(false);
  const [data, setData] = useState<{ manager: boolean; counts: Record<string, number>; requests: Row[] } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"" | "new" | "settings">("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const p = new URLSearchParams(); if (stage) p.set("stage", stage); if (q.trim()) p.set("q", q.trim()); if (mine) p.set("mine", "1");
    try { setData(await api(`/api/requests?${p}`)); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, [stage, q, mine]);
  useEffect(() => { const t = setTimeout(() => void load(), q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);
  const manager = data?.manager ?? false;
  const total = Object.values(data?.counts ?? {}).reduce((a, b) => a + b, 0);

  return <div className="bill-workspace req-workspace">
    <div className="workspace-title"><span className="eyebrow">SALES · SURVEYS · INSTALLATIONS</span><h1>Connection requests</h1>
      <p className="bill-lead">{manager ? "New customers from the sign-up page or entered here: survey, installation, then a subscriber. Payment of the first month switches the service on." : "The surveys and installations assigned to you."}</p></div>
    <div className="req-toolbar">
      <div className="bill-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={!stage} className={`nms-chip ${!stage ? "active" : ""}`} onClick={() => setStage("")}>All {total}</button>
        {(Object.keys(STAGE) as Stage[]).map((s) => <button key={s} type="button" role="tab" aria-selected={stage === s} className={`nms-chip ${stage === s ? "active" : ""}`} onClick={() => setStage(s)}>{STAGE[s].label} {data?.counts[s] ?? 0}</button>)}
      </div>
      <input id="req-search" className="text-input" placeholder="Search name, phone, address or #" value={q} onChange={(e) => setQ(e.target.value)} />
      {manager && <label className="bill-check"><input id="req-mine" type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Mine</label>}
      {manager && <button type="button" className="primary-button" onClick={() => setPanel(panel === "new" ? "" : "new")}><Plus size={13} aria-hidden /> New request</button>}
      {manager && <button type="button" className="soft-button" onClick={() => setPanel(panel === "settings" ? "" : "settings")}><Settings size={13} aria-hidden /> Sign-up page</button>}
    </div>
    {panel === "new" && <NewRequest onDone={(id) => { setPanel(""); void load(); setOpenId(id); }} onCancel={() => setPanel("")} />}
    {panel === "settings" && <RequestSettings />}
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="req-layout">
      <section className="panel ops-panel req-list">
        {!data ? <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>
          : !data.requests.length ? <div className="ops-empty">{q || stage ? "No requests match." : manager ? "No requests yet. Turn on the sign-up page (Sign-up page) and share its link, or enter one with New request." : "Nothing is assigned to you."}</div>
            : <ul className="req-rows">{data.requests.map((r) => <li key={r.id}><button type="button" className={`req-row ${openId === r.id ? "selected" : ""}`} onClick={() => setOpenId(r.id)}>
              <span className="req-row-main"><strong>#{r.id} · {r.name}</strong><span>{r.address}</span>
                <span className="nms-sub">{r.plan?.name ?? "No plan chosen"}{r.nearestMeters != null ? ` · ${r.nearestMeters} m from a FAT` : " · no location"}{r.surveyor ? ` · survey ${r.surveyor.displayName}${r.surveyAt ? ` ${when(r.surveyAt)}` : ""}` : ""}{r.installer ? ` · install ${r.installer.displayName}${r.installAt ? ` ${when(r.installAt)}` : ""}` : ""}</span></span>
              <span className="req-row-side"><span className={`bill-status ${STAGE[r.stage].tone}`}>{STAGE[r.stage].label}</span>
                {r.paymentRequestedAt && r.stage !== "DONE" && r.stage !== "LOST" && <span className={`bill-status ${r.paidAt ? "tone-ok" : "tone-none"}`}>{r.paidAt ? "Paid" : "Awaiting payment"}</span>}
                <small className="nms-sub">{when(r.stageChangedAt)}</small></span>
            </button></li>)}</ul>}
      </section>
      {openId ? <RequestDetail key={openId} id={openId} onChanged={() => void load()} onClose={() => setOpenId(null)} /> : <section className="panel ops-panel req-detail req-empty"><UserPlus size={22} aria-hidden /><p>Choose a request to see it and move it on.</p></section>}
    </div>
  </div>;
}

function NewRequest({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const [plans, setPlans] = useState<Array<{ id: string; name: string }>>([]);
  const [f, setF] = useState({ name: "", phone: "", email: "", address: "", point: "", planId: "", message: "", whatsappOptIn: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { void api<Array<{ id: string; name: string; active: boolean }>>("/api/billing/plans").then((p) => setPlans(p.filter((x) => x.active !== false))).catch(() => {}); }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    const m = f.point.match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/);
    if (f.point.trim() && !m) { setError("Location: paste it as latitude, longitude (for example 6.6204, 3.5105)."); setBusy(false); return; }
    try {
      const r = await api<{ id: string }>("/api/requests", { method: "POST", body: JSON.stringify({ name: f.name, phone: f.phone, email: f.email, address: f.address, planId: f.planId || null, message: f.message, whatsappOptIn: f.whatsappOptIn, ...(m ? { latitude: Number(m[1]), longitude: Number(m[2]) } : {}) }) });
      onDone(r.id);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setBusy(false); }
  };
  return <form className="panel ops-panel bill-form" onSubmit={(e) => void submit(e)}>
    <div className="bill-form-head"><div><span className="eyebrow">NEW REQUEST</span><h2>Phone call or walk-in</h2></div></div>
    <div className="bill-row">
      <label><span className="field-label">Name</span><input id="nr-name" className="text-input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label><span className="field-label">Phone</span><input id="nr-phone" className="text-input" required value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="0803 123 4567" /></label>
      <label><span className="field-label">E-mail (optional)</span><input id="nr-email" className="text-input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
      <label><span className="field-label">Plan</span><select id="nr-plan" className="select-input" value={f.planId} onChange={(e) => setF({ ...f, planId: e.target.value })}><option value="">Not chosen yet</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    </div>
    <div className="bill-row">
      <label className="req-wide"><span className="field-label">Address</span><input id="nr-address" className="text-input" required value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
      <label><span className="field-label">Location (optional)</span><input id="nr-point" className="text-input" value={f.point} onChange={(e) => setF({ ...f, point: e.target.value })} placeholder="6.6204, 3.5105" /></label>
    </div>
    <div className="bill-row">
      <label className="req-wide"><span className="field-label">Notes</span><input id="nr-message" className="text-input" value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>
      <label className="bill-check"><input id="nr-wa" type="checkbox" checked={f.whatsappOptIn} onChange={(e) => setF({ ...f, whatsappOptIn: e.target.checked })} /> Agreed to WhatsApp messages</label>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="bill-row"><button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save request</button><button type="button" className="text-action" onClick={onCancel}>Cancel</button></div>
  </form>;
}

type SettingsView = { enabled: boolean; coverageMeters: number; accountPrefix: string; groupIds: string[]; installFeeKobo: number; firstMonthUpfront: boolean; payBeforeInstall: boolean; groups: Array<{ id: string; title: string }>; organizationId: string; canEdit: boolean };
function RequestSettings() {
  const [v, setV] = useState<SettingsView | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api<SettingsView>("/api/requests/settings").then(setV).catch((e) => setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to load." })); }, []);
  if (!v) return msg ? <div className="form-error">{msg.text}</div> : null;
  const link = typeof window !== "undefined" ? `${window.location.origin}/join/${v.organizationId}` : `/join/${v.organizationId}`;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg(null);
    try { const { enabled, coverageMeters, accountPrefix, groupIds, installFeeKobo, firstMonthUpfront, payBeforeInstall } = v; await api("/api/requests/settings", { method: "PUT", body: JSON.stringify({ enabled, coverageMeters, accountPrefix, groupIds, installFeeKobo, firstMonthUpfront, payBeforeInstall }) }); setMsg({ ok: true, text: enabled ? "Saved. The sign-up page is open." : "Saved. The sign-up page is closed." }); }
    catch (err) { setMsg({ ok: false, text: err instanceof Error ? err.message : "Unable to save." }); } finally { setBusy(false); }
  };
  return <form className="panel ops-panel bill-form" onSubmit={(e) => void save(e)}>
    <div className="bill-form-head"><div><span className="eyebrow">SIGN-UP PAGE</span><h2>{v.enabled ? "Open: share the link on your website, WhatsApp status and flyers" : "Closed"}</h2></div></div>
    <div className="req-link"><span className="nms-mono">{link}</span>
      <button type="button" className="text-action" onClick={() => void navigator.clipboard?.writeText(link).then(() => setMsg({ ok: true, text: "Link copied." }), () => setMsg({ ok: false, text: "Copy failed: select the link and copy it." }))}><Copy size={12} aria-hidden /> Copy</button>
      <a className="text-action" href={link} target="_blank" rel="noreferrer"><ExternalLink size={12} aria-hidden /> Open</a></div>
    <fieldset className="req-fieldset" disabled={!v.canEdit}>
      <div className="bill-row">
        <label className="bill-check"><input id="rs-enabled" type="checkbox" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} /> Take requests from the sign-up page</label>
        <label><span className="field-label">Covered within (m of a FAT with a free port)</span><input id="rs-cover" className="text-input" type="number" min={50} max={5000} value={v.coverageMeters} onChange={(e) => setV({ ...v, coverageMeters: Number(e.target.value) })} /></label>
        <label><span className="field-label">Account numbers</span><input id="rs-prefix" className="text-input" value={v.accountPrefix} onChange={(e) => setV({ ...v, accountPrefix: e.target.value.toUpperCase() })} /><small className="nms-sub">{v.accountPrefix}-00001, {v.accountPrefix}-00002, …</small></label>
      </div>
      <div className="bill-row">
        <label><span className="field-label">Installation fee (₦)</span><input id="rs-fee" className="text-input" type="number" min={0} step={500} value={v.installFeeKobo / 100} onChange={(e) => setV({ ...v, installFeeKobo: Math.round(Number(e.target.value || 0) * 100) })} /></label>
        <label className="bill-check"><input id="rs-month" type="checkbox" checked={v.firstMonthUpfront} onChange={(e) => setV({ ...v, firstMonthUpfront: e.target.checked })} /> Ask for the first month with the fee</label>
        <label className="bill-check"><input id="rs-before" type="checkbox" checked={v.payBeforeInstall} onChange={(e) => setV({ ...v, payBeforeInstall: e.target.checked })} /> Schedule installations only after payment</label>
      </div>
      {v.groups.length > 0 && <div className="bill-days" role="group" aria-labelledby="rs-groups"><span className="field-label" id="rs-groups">Also tell these Telegram groups</span>
        {v.groups.map((g) => <label key={g.id} className="bill-check"><input type="checkbox" checked={v.groupIds.includes(g.id)} onChange={(e) => setV({ ...v, groupIds: e.target.checked ? [...v.groupIds, g.id] : v.groupIds.filter((x) => x !== g.id) })} /> {g.title}</label>)}</div>}
      <p className="nms-sub">Administrators, Customer Support and field supervisors who connected Telegram are told about each new request.</p>
      {v.canEdit ? <button type="submit" className="soft-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button> : <p className="nms-sub">Only administrators can change these settings.</p>}
    </fieldset>
    {msg && <p className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</p>}
  </form>;
}

function RequestDetail({ id, onChanged, onClose }: { id: string; onChanged: () => void; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [login, setLogin] = useState<{ username: string; password: string } | null>(null);
  useEffect(() => { void api<Detail>(`/api/requests/${id}`).then(setD).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")); }, [id]);
  const run = async (body: Record<string, unknown>, what: string) => {
    setBusy(what); setError("");
    try {
      const r = await api<Detail>(`/api/requests/${id}`, { method: "POST", body: JSON.stringify(body) });
      setD(r); onChanged();
      if (r.password && r.username) setLogin({ username: r.username, password: r.password });
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save."); return false; } finally { setBusy(""); }
  };
  if (!d) return <section className="panel ops-panel req-detail">{error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>}</section>;
  const isSurveyor = d.surveyor?.id === d.me; const isInstaller = d.installer?.id === d.me;
  const canSurvey = d.manager || isSurveyor; const canInstall = d.manager || isInstaller;
  const open = d.stage === "NEW" || d.stage === "SURVEY" || d.stage === "INSTALL";
  const map = d.latitude != null && d.longitude != null ? `https://www.google.com/maps/search/?api=1&query=${d.latitude},${d.longitude}` : null;

  return <section className="panel ops-panel req-detail">
    <div className="bill-form-head">
      <div><span className="eyebrow">REQUEST #{d.id} · {d.source === "WEB" ? "SIGN-UP PAGE" : "ENTERED BY STAFF"}</span><h2>{d.name} <span className={`bill-status ${STAGE[d.stage].tone}`}>{STAGE[d.stage].label}</span></h2></div>
      <button type="button" className="text-action" onClick={onClose}>Close</button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    <dl className="req-facts">
      <div><dt>Phone</dt><dd><span className="nms-mono">{d.phone}</span>{d.whatsappOptIn ? " · WhatsApp agreed" : ""}</dd></div>
      {d.email && <div><dt>E-mail</dt><dd>{d.email}</dd></div>}
      <div><dt>Address</dt><dd>{d.address}{map && <> · <a href={map} target="_blank" rel="noreferrer">Map <ExternalLink size={10} aria-hidden /></a></>}</dd></div>
      <div><dt>Plan</dt><dd>{d.plan ? `${d.plan.name} · ${naira(d.plan.priceKobo)}/month` : "Not chosen yet"}</dd></div>
      {d.message && <div><dt>They wrote</dt><dd>“{d.message}”</dd></div>}
      {d.owner && <div><dt>Follow-up</dt><dd>{d.owner.displayName}</dd></div>}
      {d.surveyResult && <div><dt>Survey</dt><dd>{d.surveyResult === "FEASIBLE" ? "Feasible" : "Not feasible"}{d.dropMeters ? ` · drop about ${d.dropMeters} m` : ""}{d.surveyNotes ? ` · ${d.surveyNotes}` : ""}</dd></div>}
      {d.fat && <div><dt>Port</dt><dd>{d.fat.code} · port {d.portNumber}</dd></div>}
      {d.customer && <div><dt>Account</dt><dd><span className="nms-mono">{d.customer.accountRef}</span>{d.subscription ? ` · PPPoE ${d.subscription.username} · ${d.subscription.status === "PENDING" ? "awaiting first payment" : d.subscription.status.toLowerCase()}` : ""}</dd></div>}
      {d.ontSerial && <div><dt>ONT</dt><dd className="nms-mono">{d.ontSerial}</dd></div>}
      {d.stage === "LOST" && <div><dt>Lost</dt><dd>{d.lostReason}</dd></div>}
    </dl>

    <h3 className="bill-h3">Coverage</h3>
    {d.latitude == null ? <p className="nms-sub">No location yet. Add one with Edit, or record the FAT and port at the survey.</p>
      : !d.nearby.length ? <p className="nms-sub">No installed FAT within 2 km.</p>
        : <div className="table-wrap"><table className="data-table bill-table"><thead><tr><th>FAT</th><th className="num">Distance</th><th className="num">Free ports</th><th></th></tr></thead>
          <tbody>{d.nearby.map((f) => <tr key={f.id} className={f.meters <= d.coverageMeters && f.free !== 0 ? "" : "req-far"}><td>{f.code}<small className="nms-sub">{f.name}</small></td><td className="num">{f.meters} m</td>
            <td className="num">{f.free === null ? `${f.used} used · capacity not recorded` : `${f.free} of ${f.capacity}`}{f.reserved ? ` (${f.reserved} held)` : ""}</td>
            <td>{open && canSurvey && <PortPicker fat={f} busy={!!busy} onHold={(port) => void run({ action: "port", fatId: f.id, portNumber: port }, "port")} />}</td></tr>)}</tbody></table></div>}

    {open && <div className="req-actions">
      {d.surveyResult !== "NOT_FEASIBLE" && <Payment key={`${d.paymentRequestedAt}-${d.payment?.outstandingKobo}`} d={d} busy={busy} run={run} canAct={d.manager} />}
      {d.manager && <Assign key={`${d.payment?.paid}`} d={d} busy={busy} run={run} />}
      {(d.stage === "NEW" || d.stage === "SURVEY") && canSurvey && <Survey d={d} busy={busy} run={run} />}
      {d.stage === "INSTALL" && canInstall && <Install d={d} busy={busy} run={run} login={login} />}
      {d.manager && <Lost busy={busy} run={run} />}
    </div>}
    {d.stage === "LOST" && d.manager && <button type="button" className="soft-button" disabled={!!busy} onClick={() => void run({ action: "reopen" }, "reopen")}>Reopen</button>}
    {d.stage === "DONE" && <p className="bill-notice"><CheckCircle2 size={12} aria-hidden /> Installed {when(d.installedAt)}. {d.subscription?.status === "PENDING" ? "The service starts as soon as the first month is paid (Subscribers → the customer's wallet: payment link, bank account or office payment)." : "The service is on."}</p>}

    <Note busy={busy} run={run} />
    <h3 className="bill-h3">History</h3>
    <ol className="req-events">{d.events.map((e) => <li key={e.id}><span className="nms-sub">{when(e.at)} · {e.actor?.displayName ?? "Sign-up page"}</span><span>{e.note ?? e.kind}</span></li>)}</ol>
  </section>;
}

type Run = (body: Record<string, unknown>, what: string) => Promise<boolean>;

function PortPicker({ fat, busy, onHold }: { fat: Fat; busy: boolean; onHold: (port: number) => void }) {
  const [port, setPort] = useState("");
  return <span className="req-port"><input className="text-input" type="number" min={1} max={fat.capacity ?? 256} placeholder="Port" aria-label={`Port on ${fat.code}`} value={port} onChange={(e) => setPort(e.target.value)} />
    <button type="button" className="text-action" disabled={busy || !port} onClick={() => onHold(Number(port))}>Hold</button></span>;
}

function Assign({ d, busy, run }: { d: Detail; busy: string; run: Run }) {
  const [f, setF] = useState({ ownerId: d.owner?.id ?? "", surveyorId: d.surveyor?.id ?? "", surveyAt: toLocalInput(d.surveyAt), installerId: d.installer?.id ?? "", installAt: toLocalInput(d.installAt), unpaidReason: "" });
  const people = (roles: string[]) => d.staff.filter((s) => roles.includes(s.role));
  const field = ["ENGINEER", "FIELD_SUPERVISOR"];
  // Payment before installation: choosing a new installer before payment needs a reason.
  const needsReason = d.paymentSettings.payBeforeInstall && !d.payment?.paid && !!f.installerId && f.installerId !== (d.installer?.id ?? "");
  return <form className="req-box" onSubmit={(e) => { e.preventDefault(); void run({ action: "assign", ownerId: f.ownerId || null, surveyorId: f.surveyorId || null, surveyAt: fromLocalInput(f.surveyAt), installerId: f.installerId || null, installAt: fromLocalInput(f.installAt), ...(needsReason && f.unpaidReason.trim() ? { unpaidReason: f.unpaidReason.trim() } : {}) }, "assign"); }}>
    <strong>Who does what</strong>
    <div className="bill-row">
      <label><span className="field-label">Follow-up</span><select className="select-input" value={f.ownerId} onChange={(e) => setF({ ...f, ownerId: e.target.value })}><option value="">—</option>{d.staff.map((s) => <option key={s.id} value={s.id}>{s.displayName}</option>)}</select></label>
      {d.stage !== "INSTALL" && <><label><span className="field-label">Survey by</span><select className="select-input" value={f.surveyorId} onChange={(e) => setF({ ...f, surveyorId: e.target.value })}><option value="">—</option>{people(field).map((s) => <option key={s.id} value={s.id}>{s.displayName}</option>)}</select></label>
        <label><span className="field-label">Survey on</span><input className="text-input" type="datetime-local" value={f.surveyAt} onChange={(e) => setF({ ...f, surveyAt: e.target.value })} /></label></>}
      <label><span className="field-label">Install by</span><select className="select-input" value={f.installerId} onChange={(e) => setF({ ...f, installerId: e.target.value })}><option value="">—</option>{people(field).map((s) => <option key={s.id} value={s.id}>{s.displayName}</option>)}</select></label>
      <label><span className="field-label">Install on</span><input className="text-input" type="datetime-local" value={f.installAt} onChange={(e) => setF({ ...f, installAt: e.target.value })} /></label>
      <button type="submit" className="soft-button" disabled={!!busy}>{busy === "assign" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save</button>
    </div>
    {needsReason && <label><span className="field-label">Not paid yet: why schedule anyway?</span><input className="text-input" value={f.unpaidReason} onChange={(e) => setF({ ...f, unpaidReason: e.target.value })} placeholder="e.g. paying cash to the installer" /></label>}
    <small className="nms-sub">Choosing an installer moves the request to Install (skipping the survey when it is not needed).{d.paymentSettings.payBeforeInstall ? " Installations are scheduled after payment." : ""}</small>
  </form>;
}

/** Ask for the installation fee (and first month), then follow the payment: Paystack link, bank account, office payment. */
function Payment({ d, busy, run, canAct }: { d: Detail; busy: string; run: Run; canAct: boolean }) {
  const s = d.paymentSettings;
  const monthKobo = s.firstMonthUpfront ? (d.plan?.priceKobo ?? 0) : 0;
  const [fee, setFee] = useState(String(s.installFeeKobo / 100));
  const [pay, setPay] = useState({ amount: d.payment ? String(d.payment.outstandingKobo / 100) : "", method: "CASH", reference: "" });
  const [copied, setCopied] = useState(false);
  const p = d.payment;
  if (!p) {
    if (!canAct) return null;
    const feeKobo = Math.round(Number(fee || 0) * 100);
    return <div className="req-box">
      <strong>Payment</strong>
      <div className="bill-row">
        <label><span className="field-label">Installation fee (₦)</span><input className="text-input" type="number" min={0} step={500} value={fee} onChange={(e) => setFee(e.target.value)} /></label>
        <span className="nms-sub req-sum">{s.firstMonthUpfront ? (d.plan ? `+ first month ${naira(monthKobo)} (${d.plan.name})` : "Choose the plan with Edit first: the first month is asked for too.") : ""}<br /><strong>Total {naira(feeKobo + monthKobo)}</strong></span>
        <button type="button" className="primary-button" disabled={!!busy || (s.firstMonthUpfront && !d.plan)} onClick={() => void run({ action: "charge", feeKobo }, "charge")}>{busy === "charge" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Ask for payment</button>
      </div>
      <small className="nms-sub">Creates the customer&apos;s account and wallet{feeKobo ? " and charges the fee to it" : ""}. Whatever they pay (Paystack, transfer, office) goes into the wallet{s.firstMonthUpfront ? "; the first month starts the service after installation" : ""}.</small>
    </div>;
  }
  return <div className="req-box">
    <strong>Payment {p.paid ? <span className="bill-status tone-ok"><CheckCircle2 size={10} aria-hidden /> Paid</span> : <span className="bill-status tone-none">{naira(p.outstandingKobo)} to pay</span>}</strong>
    <span className="nms-sub">Asked {naira(p.dueKobo)}{p.feeKobo ? ` (installation ${naira(p.feeKobo)}${p.dueKobo > p.feeKobo ? ` + first month ${naira(p.dueKobo - p.feeKobo)}` : ""})` : ""} · wallet now {naira(p.balanceKobo)}</span>
    {!p.paid && canAct && <>
      <div className="bill-row">
        <button type="button" className="soft-button" disabled={!!busy} onClick={() => void run({ action: "paylink" }, "paylink")}>{busy === "paylink" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Paystack payment link</button>
        <button type="button" className="soft-button" disabled={!!busy} onClick={() => void run({ action: "bankaccount" }, "bankaccount")}>{busy === "bankaccount" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Bank account for transfer</button>
      </div>
      {d.link && <div className="req-link"><span className="nms-mono">{d.link}</span><button type="button" className="text-action" onClick={() => void navigator.clipboard?.writeText(d.link!).then(() => setCopied(true), () => setCopied(false))}><Copy size={12} aria-hidden /> {copied ? "Copied" : "Copy"}</button><span className="nms-sub">Send it to the customer by WhatsApp or SMS.</span></div>}
      {d.account && <div className="req-link"><span>{d.account.accountNumber ? <><strong className="nms-mono">{d.account.accountNumber}</strong> · {d.account.bankName} · {d.account.accountName}</> : "The bank is still assigning the account number; look again in a minute."}</span><span className="nms-sub">Transfers to it are credited automatically.</span></div>}
      <form className="bill-row" onSubmit={(e) => { e.preventDefault(); void run({ action: "payment", amountKobo: Math.round(Number(pay.amount) * 100), method: pay.method, ...(pay.reference.trim() ? { reference: pay.reference.trim() } : {}) }, "payment"); }}>
        <label><span className="field-label">Paid at the office (₦)</span><input className="text-input" type="number" min={1} step="any" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></label>
        <label><span className="field-label">How</span><select className="select-input" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}><option value="CASH">Cash</option><option value="TRANSFER">Bank transfer</option><option value="POS">POS</option><option value="OTHER">Other</option></select></label>
        <label><span className="field-label">Reference (optional)</span><input className="text-input" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></label>
        <button type="submit" className="soft-button" disabled={!!busy || !Number(pay.amount)}>{busy === "payment" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Record payment</button>
      </form>
    </>}
  </div>;
}

function Survey({ d, busy, run }: { d: Detail; busy: string; run: Run }) {
  const near = d.nearby.find((f) => f.meters <= d.coverageMeters && f.free !== 0) ?? d.nearby[0];
  const [f, setF] = useState({ result: "FEASIBLE", notes: "", dropMeters: "", fatId: d.fat?.id ?? near?.id ?? "", portNumber: d.portNumber ? String(d.portNumber) : "" });
  return <form className="req-box" onSubmit={(e) => { e.preventDefault(); void run({ action: "survey", result: f.result, notes: f.notes || undefined, dropMeters: f.dropMeters ? Number(f.dropMeters) : null, ...(f.result === "FEASIBLE" && f.fatId && f.portNumber ? { fatId: f.fatId, portNumber: Number(f.portNumber) } : {}) }, "survey"); }}>
    <strong>Survey result</strong>
    <div className="bill-row">
      <label><span className="field-label">Result</span><select className="select-input" value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}><option value="FEASIBLE">Feasible</option><option value="NOT_FEASIBLE">Not feasible</option></select></label>
      <label><span className="field-label">Drop length (m)</span><input className="text-input" type="number" min={0} value={f.dropMeters} onChange={(e) => setF({ ...f, dropMeters: e.target.value })} /></label>
      {f.result === "FEASIBLE" && d.nearby.length > 0 && <><label><span className="field-label">FAT</span><select className="select-input" value={f.fatId} onChange={(e) => setF({ ...f, fatId: e.target.value })}><option value="">Later</option>{d.nearby.map((x) => <option key={x.id} value={x.id}>{x.code} ({x.meters} m)</option>)}</select></label>
        <label><span className="field-label">Port</span><input className="text-input" type="number" min={1} value={f.portNumber} onChange={(e) => setF({ ...f, portNumber: e.target.value })} /></label></>}
    </div>
    <label><span className="field-label">Notes</span><input className="text-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Route, poles, building access…" /></label>
    <button type="submit" className="soft-button" disabled={!!busy}>{busy === "survey" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Save survey</button>
  </form>;
}

function Install({ d, busy, run, login }: { d: Detail; busy: string; run: Run; login: { username: string; password: string } | null }) {
  const [planId, setPlanId] = useState(d.plan?.id ?? d.plans[0]?.id ?? "");
  const [nasId, setNasId] = useState(d.routers.length === 1 ? d.routers[0].id : "");
  const [f, setF] = useState({ ontSerial: "", dropMeters: d.dropMeters ? String(d.dropMeters) : "", startActive: false, paidUntil: "" });
  return <div className="req-box">
    <strong>Installation</strong>
    {!d.subscription ? <div className="bill-row">
      {!d.plan && <label><span className="field-label">Plan</span><select className="select-input" value={planId} onChange={(e) => setPlanId(e.target.value)}>{d.plans.map((p) => <option key={p.id} value={p.id}>{p.name} · {naira(p.priceKobo)}</option>)}</select></label>}
      {d.routers.length > 1 && <label><span className="field-label">Router</span><select className="select-input" value={nasId} onChange={(e) => setNasId(e.target.value)}><option value="">Not set</option>{d.routers.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
      <button type="button" className="primary-button" disabled={!!busy || !planId} onClick={() => void run({ action: "login", planId, nasId: nasId || null }, "login")}>{busy === "login" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <KeyRound size={13} aria-hidden />} Create account and PPPoE login</button>
      <small className="nms-sub">Creates the customer ({d.manager ? "account number from the sign-up settings" : "next account number"}) and a login that waits for the first payment. Do this at the installation: the password is shown once.</small>
    </div> : <div className="bill-row">
      <span className="nms-sub">Account {d.customer?.accountRef} · PPPoE {d.subscription.username}</span>
      <button type="button" className="text-action" disabled={!!busy} onClick={() => void run({ action: "login" }, "login")}><KeyRound size={12} aria-hidden /> New password for the router</button>
    </div>}
    {login && <div className="req-login" role="status"><span>Put this in the customer&apos;s router (PPPoE). It is shown once:</span>
      <span className="nms-mono">User name: <strong>{login.username}</strong></span><span className="nms-mono">Password: <strong>{login.password}</strong></span>
      <button type="button" className="text-action" onClick={() => void navigator.clipboard?.writeText(`${login.username}\n${login.password}`).catch(() => {})}><Copy size={12} aria-hidden /> Copy both</button></div>}
    {d.subscription && <form className="bill-row" onSubmit={(e) => { e.preventDefault(); void run({ action: "installed", ontSerial: f.ontSerial, dropMeters: f.dropMeters ? Number(f.dropMeters) : null, ...(f.startActive && f.paidUntil ? { paidUntil: new Date(`${f.paidUntil}T22:59:59.000Z`).toISOString() } : {}) }, "installed"); }}>
      <label><span className="field-label">ONT serial</span><input className="text-input nms-mono" required value={f.ontSerial} onChange={(e) => setF({ ...f, ontSerial: e.target.value })} /></label>
      <label><span className="field-label">Drop length (m)</span><input className="text-input" type="number" min={0} value={f.dropMeters} onChange={(e) => setF({ ...f, dropMeters: e.target.value })} /></label>
      {d.manager && <label className="bill-check"><input type="checkbox" checked={f.startActive} onChange={(e) => setF({ ...f, startActive: e.target.checked })} /> Paid already: start now until</label>}
      {d.manager && f.startActive && <input className="text-input" type="date" aria-label="Paid until" value={f.paidUntil} onChange={(e) => setF({ ...f, paidUntil: e.target.value })} />}
      <button type="submit" className="primary-button" disabled={!!busy || (f.startActive && !f.paidUntil)}>{busy === "installed" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <CheckCircle2 size={13} aria-hidden />} Installed</button>
    </form>}
  </div>;
}

function Lost({ busy, run }: { busy: string; run: Run }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(LOST_REASONS[0]);
  const [note, setNote] = useState("");
  if (!open) return <button type="button" className="text-action req-lost" onClick={() => setOpen(true)}>Mark as lost…</button>;
  return <form className="req-box" onSubmit={(e) => { e.preventDefault(); void run({ action: "lost", reason, note: note || undefined }, "lost").then((ok) => ok && setOpen(false)); }}>
    <strong>Mark as lost</strong>
    <div className="bill-row">
      <label><span className="field-label">Reason</span><select className="select-input" value={reason} onChange={(e) => setReason(e.target.value)}>{LOST_REASONS.map((r) => <option key={r}>{r}</option>)}</select></label>
      <label className="req-wide"><span className="field-label">Note</span><input className="text-input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <button type="submit" className="soft-button" disabled={!!busy}>Mark lost</button><button type="button" className="text-action" onClick={() => setOpen(false)}>Cancel</button>
    </div>
  </form>;
}

function Note({ busy, run }: { busy: string; run: Run }) {
  const [text, setText] = useState("");
  return <form className="req-note" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void run({ action: "note", text }, "note").then((ok) => ok && setText("")); }}>
    <input className="text-input" placeholder="Add a note (call outcome, access details…)" aria-label="Note" value={text} onChange={(e) => setText(e.target.value)} />
    <button type="submit" className="soft-button" disabled={!!busy || !text.trim()}>Add</button>
  </form>;
}
