"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Check, Eye, KeyRound, LoaderCircle, Lock, Send, ShieldCheck, X } from "lucide-react";

/**
 * ONU provisioning (docs/p13-operations-platform-plan.md T5). A person asks for a change, sees the
 * exact commands first, and the request is approved (a second person for disconnecting ones).
 * PREVIEW STAGE: nothing is sent to an OLT yet; approved requests wait until sending is switched on
 * after the test on a spare PON port.
 */

export type OnuKind = "ONU_AUTHORIZE" | "ONU_RENAME" | "ONU_REBOOT" | "ONU_DISABLE" | "ONU_ENABLE" | "ONU_REMOVE";
const LABEL: Record<OnuKind, string> = { ONU_AUTHORIZE: "Register ONU", ONU_RENAME: "Rename ONU", ONU_REBOOT: "Reboot ONU", ONU_DISABLE: "Disable ONU", ONU_ENABLE: "Enable ONU", ONU_REMOVE: "Remove ONU" };
const STATUS: Record<string, { label: string; tone: string }> = {
  AWAITING_APPROVAL: { label: "Waiting for approval", tone: "tone-warn" }, APPROVED: { label: "Approved", tone: "tone-ok" }, RUNNING: { label: "Sending", tone: "tone-warn" },
  DONE: { label: "Done (confirmed)", tone: "tone-ok" }, FAILED: { label: "Failed", tone: "tone-bad" }, REJECTED: { label: "Rejected", tone: "tone-none" },
  CANCELLED: { label: "Cancelled", tone: "tone-none" }, EXPIRED: { label: "Expired", tone: "tone-none" },
};

type Customer = { id: string; accountRef: string; name: string } | null;
type Preview = { kind: OnuKind; summary: string; commands: string[]; destructive: boolean; warnings: string[]; impact: { customer: Customer; place: string }; sending: boolean };
type Operation = { id: string; kind: string; summary: string; preview: string; destructive: boolean; status: string; createdAt: string; approvedAt: string | null; decisionNote: string | null;
  finishedAt: string | null; output: string | null; verified: boolean | null; verifyNote: string | null; mine: boolean; device: { id: string; name: string };
  requestedBy: { displayName: string } | null; approvedBy: { displayName: string } | null };
type Ops = { sending: boolean; me: { id: string; canRequest: boolean; canApprove: boolean; twoFactor: boolean }; operations: Operation[] };
type Vendor = "VSOL" | "HUAWEI" | "ZTE";
type VendorSettings = { label: string; verified: boolean; profiles: string[]; templates: Record<string, string[]>; defaults: Record<string, string[]>; changed: string[] };
type Olt = { id: string; name: string; vendor: string | null; model: string | null; state: string; supported: boolean; provisioningVendor?: Vendor | null; verified?: boolean; writeEnabled: boolean; writeEnabledAt: string | null; cliProtocol: string | null; cliPort: number | null; cliCredentialHint: string | null };
type Settings = { sending: boolean; profiles: string[]; defaultVlan: number | null; templates: Record<string, string[]>; defaults: Record<string, string[]>; changed: string[]; kinds: Array<{ key: string; label: string }>; olts: Olt[]; vendors?: Record<Vendor, VendorSettings> };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export const PreviewStageNote = () => <div className="nms-prov-stage" role="note"><Lock size={13} aria-hidden /> <span><strong>Preview stage:</strong> nothing is sent to the OLT yet. Requests can be checked and approved; they are sent only after the test on a spare PON port.</span></div>;

/** Ask for one change on an ONU: fill in, preview the commands, then request. */
export function OnuActionDialog({ deviceId, kind, ontId, discoveryId, serial, defaultName, onClose, onDone }: {
  deviceId: string; kind: OnuKind; ontId?: string; discoveryId?: string; serial?: string; defaultName?: string | null; onClose: () => void; onDone?: () => void;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [form, setForm] = useState({ profile: "", name: defaultName ?? "", vlan: "", onu: "" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    call<Settings>("/api/nms/provisioning").then((s) => {
      // The OLT's own make (T12): its profiles.
      const v = s.olts.find((o) => o.id === deviceId)?.provisioningVendor ?? "VSOL";
      const own = s.vendors?.[v]; const mine = own ? { ...s, profiles: own.profiles } : s;
      setSettings(mine); setForm((f) => ({ ...f, profile: f.profile || mine.profiles[0] || "", vlan: f.vlan || (s.defaultVlan ? String(s.defaultVlan) : "") }));
    }).catch((e) => setError(e.message));
  }, [deviceId]);
  const input = () => ({
    deviceId, kind, ...(ontId ? { ontId } : {}), ...(discoveryId ? { discoveryId } : {}),
    ...(kind === "ONU_AUTHORIZE" ? { profile: form.profile, vlan: form.vlan ? Number(form.vlan) : null, ...(form.onu ? { onu: Number(form.onu) } : {}), ...(form.name ? { name: form.name } : {}) } : {}),
    ...(kind === "ONU_RENAME" ? { name: form.name } : {}),
  });
  const run = async (action: "preview" | "request", e?: FormEvent) => {
    e?.preventDefault(); setBusy(true); setError("");
    try {
      if (action === "preview") setPreview(await call<Preview>("/api/nms/operations", { method: "POST", body: JSON.stringify({ action, ...input() }) }));
      else {
        const r = await call<{ status: string; summary: string }>("/api/nms/operations", { method: "POST", body: JSON.stringify({ action, ...input() }) });
        setDone(r.status === "AWAITING_APPROVAL" ? "Requested. A second person (administrator or NOC engineer) must approve it." : "Requested and approved (it does not disconnect anyone).");
        onDone?.();
      }
    } catch (err) { setError(err instanceof Error ? err.message : "That did not work."); } finally { setBusy(false); }
  };
  const change = (k: keyof typeof form, v: string) => { setForm({ ...form, [k]: v }); setPreview(null); };

  return <div className="account-dialog-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="panel nms-prov-dialog" role="dialog" aria-modal="true" aria-label={LABEL[kind]}>
      <div className="ops-panel-heading"><div><span className="eyebrow">ONU CHANGE</span><h2>{LABEL[kind]}{serial ? ` ${serial}` : ""}</h2></div>
        <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
      <PreviewStageNote />
      {done ? <><div className="nms-prov-done"><Check size={14} aria-hidden /> {done}</div><p className="nms-hint">Follow it under Network monitoring → ONU changes.</p>
        <div className="form-actions"><button type="button" className="primary-button" onClick={onClose}>Close</button></div></>
      : <form className="nms-prov-form" onSubmit={(e) => void run("preview", e)}>
        {kind === "ONU_AUTHORIZE" && <>
          <label><span className="field-label">ONU profile</span>
            {settings?.profiles.length ? <select className="text-input" value={form.profile} onChange={(e) => change("profile", e.target.value)}>{settings.profiles.map((p) => <option key={p}>{p}</option>)}</select>
              : <input className="text-input" value={form.profile} maxLength={32} placeholder="As named on the OLT" onChange={(e) => change("profile", e.target.value)} />}</label>
          <label><span className="field-label">VLAN (internet service)</span><input className="text-input" inputMode="numeric" value={form.vlan} placeholder="None" onChange={(e) => change("vlan", e.target.value.replace(/\D/g, ""))} /></label>
          <label><span className="field-label">ONU number</span><input className="text-input" inputMode="numeric" value={form.onu} placeholder="Next free" onChange={(e) => change("onu", e.target.value.replace(/\D/g, ""))} /></label>
        </>}
        {(kind === "ONU_AUTHORIZE" || kind === "ONU_RENAME") && <label className="nms-prov-wide"><span className="field-label">Name on the OLT</span>
          <input className="text-input" value={form.name} maxLength={32} placeholder={kind === "ONU_AUTHORIZE" ? "Customer's account number" : ""} onChange={(e) => change("name", e.target.value)} />
          <small className="nms-sub">Letters, digits, - _ . @ only; no spaces.</small></label>}
        {error && <div className="form-error nms-prov-wide">{error}</div>}
        {preview && <div className="nms-prov-preview nms-prov-wide">
          <div><strong>{preview.summary}</strong>{preview.impact.customer && <small className="nms-sub">Customer: {preview.impact.customer.accountRef} · {preview.impact.customer.name}</small>}</div>
          {preview.warnings.map((w) => <div key={w} className="nms-prov-warn"><AlertTriangle size={12} aria-hidden /> {w}</div>)}
          <span className="field-label">Commands that will be sent</span>
          <pre className="nms-prov-commands">{preview.commands.join("\n")}</pre>
          {preview.destructive && <p className="nms-hint">This disconnects a customer: a second person must approve it.</p>}
        </div>}
        <div className="form-actions nms-prov-wide">
          <button type="submit" className="soft-button" disabled={busy}>{busy && !preview ? <LoaderCircle size={13} className="spin" /> : <Eye size={13} />} Preview commands</button>
          <button type="button" className="primary-button" disabled={busy || !preview} onClick={() => void run("request")} title={preview ? "" : "Preview the commands first"}><Send size={13} /> Request</button>
        </div>
      </form>}
    </div>
  </div>;
}

/** Requests (approve, reject, cancel) and provisioning settings. */
export function ProvisioningPanel({ canManage, onClose }: { canManage: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<"requests" | "settings">("requests");
  const [ops, setOps] = useState<Ops | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const load = useCallback(async () => { try { setOps(await call<Ops>("/api/nms/operations")); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); } }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30_000); return () => clearInterval(t); }, [load]);
  const decide = async (id: string, action: "approve" | "reject" | "cancel") => {
    const note = action === "approve" ? null : window.prompt(action === "reject" ? "Why is it rejected? (optional)" : "Cancel this request? Say why (optional).", "");
    if (note === null && action !== "approve") return;
    setBusy(id); setError("");
    try { await call(`/api/nms/operations/${id}`, { method: "POST", body: JSON.stringify({ action, ...(note ? { note } : {}) }) }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "That did not work."); } finally { setBusy(""); }
  };
  const waiting = ops?.operations.filter((o) => o.status === "AWAITING_APPROVAL") ?? [];

  return <section className="panel ops-panel nms-bw nms-prov" aria-label="ONU changes">
    <div className="ops-panel-heading"><div><span className="eyebrow">ONU CHANGES</span><h2>{waiting.length ? `${waiting.length} waiting for approval` : "Requests and settings"}</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    {ops && !ops.sending && <PreviewStageNote />}
    {ops && !ops.me.twoFactor && <div className="nms-prov-warn"><ShieldCheck size={12} aria-hidden /> Requesting and approving need two-step sign-in on your account (shield button in the top bar).</div>}
    <div className="nms-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === "requests"} className={`nms-chip ${tab === "requests" ? "active" : ""}`} onClick={() => setTab("requests")}>Requests</button>
      <button type="button" role="tab" aria-selected={tab === "settings"} className={`nms-chip ${tab === "settings" ? "active" : ""}`} onClick={() => setTab("settings")}>Settings</button>
    </div>
    {error && <div className="form-error">{error}</div>}
    {tab === "requests" && (!ops ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>
      : !ops.operations.length ? <div className="ops-empty">No requests yet. Register a waiting ONU from ONU discovery, or use the actions on an OLT&apos;s ONU list.</div>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Asked</th><th>Change</th><th>Status</th><th>Who</th><th></th></tr></thead>
        <tbody>{ops.operations.map((o) => <OperationRow key={o.id} o={o} me={ops.me} sending={ops.sending} busy={busy === o.id} open={openId === o.id} onToggle={() => setOpenId(openId === o.id ? null : o.id)} onDecide={decide} />)}</tbody>
      </table></div>)}
    {tab === "settings" && <SettingsTab canManage={canManage} />}
  </section>;
}

function OperationRow({ o, me, sending, busy, open, onToggle, onDecide }: { o: Operation; me: Ops["me"]; sending: boolean; busy: boolean; open: boolean; onToggle: () => void; onDecide: (id: string, a: "approve" | "reject" | "cancel") => void }) {
  const s = STATUS[o.status] ?? { label: o.status, tone: "tone-none" };
  return <>
    <tr>
      <td><small>{new Date(o.createdAt).toLocaleString()}</small></td>
      <td><button type="button" className="text-action" onClick={onToggle} aria-expanded={open}>{o.summary}</button>{o.destructive && <small className="nms-sub tone-bad-ink">disconnects a customer</small>}</td>
      <td><span className={`bill-status ${s.tone}`}>{s.label}</span>{o.status === "APPROVED" && !sending && <small className="nms-sub">waits: sending is off (preview stage)</small>}
        {o.verifyNote && <small className="nms-sub">{o.verifyNote}</small>}{o.decisionNote && <small className="nms-sub">{o.decisionNote}</small>}</td>
      <td><small>{o.requestedBy?.displayName ?? "—"}{o.approvedBy && <><br />{o.status === "REJECTED" ? "rejected" : "approved"} by {o.approvedBy.displayName}</>}</small></td>
      <td className="nms-ipam-actions">
        {o.status === "AWAITING_APPROVAL" && me.canApprove && !o.mine && <>
          <button type="button" className="text-action" disabled={busy || !me.twoFactor} onClick={() => onDecide(o.id, "approve")}><Check size={12} /> Approve</button>
          <button type="button" className="text-action" disabled={busy} onClick={() => onDecide(o.id, "reject")}>Reject</button></>}
        {(o.status === "AWAITING_APPROVAL" || o.status === "APPROVED") && (o.mine || me.canApprove) && <button type="button" className="text-action" disabled={busy} onClick={() => onDecide(o.id, "cancel")}>Cancel</button>}
      </td>
    </tr>
    {open && <tr><td colSpan={5}><div className="nms-prov-preview">
      <span className="field-label">Commands {o.output ? "sent" : "to send"}</span><pre className="nms-prov-commands">{o.output || o.preview}</pre>
    </div></td></tr>}
  </>;
}

function SettingsTab({ canManage }: { canManage: boolean }) {
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [draft, setDraft] = useState<{ profiles: string; defaultVlan: string; templates: Record<string, string> } | null>(null);
  const [vendor, setVendor] = useState<Vendor>("VSOL");
  const [login, setLogin] = useState<{ deviceId: string; protocol: "TELNET" | "SSH"; port: string; username: string; password: string; enablePassword: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const d = await call<Settings>("/api/nms/provisioning"); setS(d);
      const own = d.vendors?.[vendor] ?? { profiles: d.profiles, templates: d.templates };
      setDraft({ profiles: own.profiles.join("\n"), defaultVlan: d.defaultVlan ? String(d.defaultVlan) : "", templates: Object.fromEntries(Object.entries(own.templates).map(([k, v]) => [k, v.join("\n")])) });
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, [vendor]);
  useEffect(() => { void load(); }, [load]);
  const post = async (body: unknown, message: string) => {
    setError(""); setSaved("");
    try { await call("/api/nms/provisioning", { method: "POST", body: JSON.stringify(body) }); setSaved(message); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!draft) return; setError(""); setSaved("");
    try {
      await call("/api/nms/provisioning", { method: "PUT", body: JSON.stringify({
        vendor,
        profiles: draft.profiles.split(/[\n,]/).map((p) => p.trim()).filter(Boolean), defaultVlan: draft.defaultVlan ? Number(draft.defaultVlan) : null,
        templates: Object.fromEntries(Object.entries(draft.templates).map(([k, v]) => [k, v.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim())])),
      }) });
      setSaved("Saved."); await load();
    } catch (err) { setError(err instanceof Error ? err.message : "That did not work."); }
  };
  if (!s || !draft) return error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>;

  return <div className="nms-prov-settings">
    {error && <div className="form-error">{error}</div>}{saved && <div className="nms-prov-done"><Check size={13} aria-hidden /> {saved}</div>}
    <h3 className="nms-olt-h">OLTs</h3>
    <div className="table-wrap"><table className="data-table"><thead><tr><th>OLT</th><th>Changes from FiberOps</th><th>Command-line login</th></tr></thead>
      <tbody>{s.olts.map((o) => <tr key={o.id}>
        <td>{o.name}<small className="nms-sub">{[o.vendor, o.model].filter(Boolean).join(" ")}{!o.supported ? " · make not supported" : !o.verified ? " · commands unverified" : ""}</small></td>
        <td>{o.writeEnabled ? <span className="bill-status tone-warn">Allowed</span> : <span className="bill-status tone-none">Off</span>}
          {canManage && o.supported && <button type="button" className="text-action" onClick={() => {
            if (!o.writeEnabled && !window.confirm(`Allow change requests on ${o.name}? Requests still need approval, and in the preview stage nothing is sent.`)) return;
            void post({ action: "writes", deviceId: o.id, enabled: !o.writeEnabled }, o.writeEnabled ? `Changes stopped on ${o.name}; open requests were cancelled.` : `Change requests allowed on ${o.name}.`);
          }}>{o.writeEnabled ? "Stop" : "Allow"}</button>}</td>
        <td>{o.cliCredentialHint ? <><KeyRound size={11} aria-hidden /> {o.cliCredentialHint} · port {o.cliPort}</> : "None saved"}
          {canManage && o.supported && <><button type="button" className="text-action" onClick={() => setLogin({ deviceId: o.id, protocol: "TELNET", port: "23", username: "", password: "", enablePassword: "" })}>{o.cliCredentialHint ? "Replace" : "Add"}</button>
            {o.cliCredentialHint && <button type="button" className="text-action" onClick={() => { if (window.confirm(`Remove the saved login for ${o.name}?`)) void post({ action: "login", deviceId: o.id, login: null }, "Login removed."); }}>Remove</button>}</>}</td>
      </tr>)}</tbody></table></div>
    {login && <form className="nms-prov-form" onSubmit={(e) => { e.preventDefault(); void post({ action: "login", deviceId: login.deviceId, login: { protocol: login.protocol, port: Number(login.port) || undefined, username: login.username, password: login.password, enablePassword: login.enablePassword || null } }, "Login saved (encrypted; it is not shown again).").then(() => setLogin(null)); }}>
      <label><span className="field-label">Protocol</span><select className="text-input" value={login.protocol} onChange={(e) => setLogin({ ...login, protocol: e.target.value as "TELNET" | "SSH", port: e.target.value === "SSH" ? "22" : "23" })}><option value="TELNET">Telnet</option><option value="SSH">SSH (not used yet)</option></select></label>
      <label><span className="field-label">Port</span><input className="text-input" inputMode="numeric" value={login.port} onChange={(e) => setLogin({ ...login, port: e.target.value.replace(/\D/g, "") })} /></label>
      <label><span className="field-label">User name</span><input className="text-input" autoComplete="off" value={login.username} onChange={(e) => setLogin({ ...login, username: e.target.value })} /></label>
      <label><span className="field-label">Password</span><input className="text-input" type="password" autoComplete="new-password" value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} /></label>
      <label><span className="field-label">Enable password (if different)</span><input className="text-input" type="password" autoComplete="new-password" value={login.enablePassword} onChange={(e) => setLogin({ ...login, enablePassword: e.target.value })} /></label>
      <p className="nms-hint nms-prov-wide">Telnet sends this password unencrypted: only over the management network. Stored encrypted; used only to send approved requests once sending is on.</p>
      <div className="form-actions nms-prov-wide"><button type="button" className="soft-button" onClick={() => setLogin(null)}>Cancel</button><button type="submit" className="primary-button">Save login</button></div>
    </form>}

    <form className="nms-prov-form" onSubmit={(e) => void save(e)}>
      <label><span className="field-label">ONU profiles for {s.vendors?.[vendor]?.label ?? vendor} OLTs (one per line, as named on the OLT)</span><textarea className="text-input" rows={4} value={draft.profiles} disabled={!canManage} onChange={(e) => setDraft({ ...draft, profiles: e.target.value })} /></label>
      <label><span className="field-label">Default internet VLAN</span><input className="text-input" inputMode="numeric" value={draft.defaultVlan} disabled={!canManage} placeholder="None" onChange={(e) => setDraft({ ...draft, defaultVlan: e.target.value.replace(/\D/g, "") })} /></label>
      <div className="nms-prov-wide"><span className="field-label">Command templates</span>
        <div className="nms-tabs" role="tablist" aria-label="OLT make">{(["VSOL", "HUAWEI", "ZTE"] as Vendor[]).map((v) => <button key={v} type="button" role="tab" aria-selected={vendor === v} className={`nms-chip ${vendor === v ? "active" : ""}`} onClick={() => setVendor(v)}>{s.vendors?.[v]?.label ?? v}{s.vendors?.[v] && !s.vendors[v].verified ? " · unverified" : ""}</button>)}</div>
        <p className="nms-hint">From each vendor&apos;s command reference, <strong>not checked on a real OLT</strong>{vendor === "HUAWEI" ? " (the profile is used as both the line and the service profile name)" : vendor === "ZTE" ? " (the profile is the ONU type; changes are confirmed by reading the ONU list back, which on ZTE is itself not yet checked on a real OLT)" : ""}. Before a test on a spare port, compare them with what your engineers type and correct them here. The profiles above belong to this make. Values: {"{pon} {frame} {slot} {port} {onu} {serial} {serialhex} {profile} {name} {vlan}"}; {"{service}"} is where the VLAN lines go.</p></div>
      {s.kinds.map((k) => <label key={`${vendor}-${k.key}`} className="nms-prov-wide"><span className="field-label">{k.label}{(s.vendors?.[vendor]?.changed ?? s.changed).includes(k.key) && " · changed"}</span>
        <textarea className="text-input nms-mono" rows={Math.min(10, (draft.templates[k.key] ?? "").split("\n").length + 1)} value={draft.templates[k.key] ?? ""} disabled={!canManage}
          onChange={(e) => setDraft({ ...draft, templates: { ...draft.templates, [k.key]: e.target.value } })} />
        {canManage && (s.vendors?.[vendor]?.changed ?? s.changed).includes(k.key) && <button type="button" className="text-action" onClick={() => setDraft({ ...draft, templates: { ...draft.templates, [k.key]: (s.vendors?.[vendor]?.defaults ?? s.defaults)[k.key].join("\n") } })}>Back to the default</button>}</label>)}
      {canManage && <div className="form-actions nms-prov-wide"><button type="submit" className="primary-button">Save settings</button></div>}
    </form>
  </div>;
}
