"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PlatformBackups } from "@/app/platform-backups";
import { Building2, KeyRound, LoaderCircle, Pause, Play, Plus, X } from "lucide-react";

/**
 * Platform console (docs/p11-modules.md §7): the platform operator's view of every organization on
 * this server — modules, counts, add, rename, suspend. Changes are kept in each organization's audit.
 */

type ModuleInfo = { key: string; label: string; serverOn: boolean };
type Org = {
  id: string; name: string; modules: string[]; modulesChangedAt: string | null; suspendedAt: string | null; suspendedReason: string | null; createdAt: string; sampleData?: boolean;
  admins: Array<{ email: string; name: string }>;
  counts: { users: number; devices: number; onts: number; subscribers: number; customers: number };
};
type View = { me: string; modules: ModuleInfo[]; organizations: Org[]; history: Array<{ id: string; action: string; at: string; organization: string; by: string | null; label: string }> };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", headers: { "Content-Type": "application/json" }, ...init });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Something went wrong.");
  return data as T;
}
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function PlatformConsole() {
  const [v, setV] = useState<View | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; email: string; password: string } | null>(null);
  const load = useCallback(() => api<View>("/api/platform/organizations").then(setV).catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")), []);
  useEffect(() => { void load(); }, [load]);

  if (!v) return <div className="bill-workspace">{error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div>}</div>;
  const label = (key: string) => v.modules.find((m) => m.key === key)?.label ?? key;
  return <div className="bill-workspace">
    <div className="workspace-title"><span className="eyebrow">PLATFORM</span><h1>Organizations</h1>
      <p className="bill-lead">Every organization on this server, the modules it has and what it uses. Only you can add organizations or switch modules.</p></div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {created && <div className="bill-secret" role="status"><KeyRound size={16} aria-hidden />
      <div><strong>{created.name}: first administrator&apos;s sign-in — shown only now</strong>
        <p>E-mail <code>{created.email}</code> · One-time password <code>{created.password}</code></p>
        <small>Send these to the administrator by a private channel. They choose their own password at first sign-in.</small></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={() => setCreated(null)}><X size={13} /></button></div>}
    <div className="bill-toolbar">{!adding && <button type="button" className="primary-button" onClick={() => setAdding(true)}><Plus size={14} aria-hidden /> Add organization</button>}</div>
    {adding && <AddOrganization modules={v.modules} onClose={() => setAdding(false)} onCreated={async (c) => { setCreated(c); setAdding(false); await load(); }} />}
    <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Organization</th><th>Modules</th><th className="num">Staff</th><th className="num">Devices</th><th className="num">ONTs</th><th className="num">Subscribers</th><th className="num">Customers</th><th /></tr></thead>
      <tbody>{v.organizations.map((o) => <tr key={o.id} className={o.suspendedAt ? "muted" : ""}>
        <td><strong>{o.name}</strong>{o.id === v.me && <small className="nms-sub">your organization</small>}{o.sampleData && <small className="nms-sub">sample data loaded</small>}
          {o.suspendedAt && <small className="nms-sub tone-bad-ink">Suspended {day(o.suspendedAt)}{o.suspendedReason ? ` · ${o.suspendedReason}` : ""}</small>}
          <small className="nms-sub">{o.admins.map((a) => a.email).join(", ") || "no administrator"} · since {day(o.createdAt)}</small></td>
        <td>{o.modules.filter((m) => m !== "core").map((m) => label(m)).join(" · ") || "Core only"}</td>
        <td className="num">{o.counts.users}</td><td className="num">{o.counts.devices}</td><td className="num">{o.counts.onts}</td><td className="num">{o.counts.subscribers}</td><td className="num">{o.counts.customers}</td>
        <td><button type="button" className="text-action" onClick={() => setEditing(editing === o.id ? null : o.id)}>{editing === o.id ? "Close" : "Edit"}</button></td>
      </tr>)}</tbody>
    </table></div>
    {editing && v.organizations.find((o) => o.id === editing) && <EditOrganization key={editing} org={v.organizations.find((o) => o.id === editing)!} modules={v.modules} isMine={editing === v.me}
      onDone={async () => { setEditing(null); await load(); }} />}
    <PlatformBackups />
    <section className="panel ops-panel">
      <div className="bill-form-head"><div><span className="eyebrow">HISTORY</span><h2>Recent platform changes</h2></div></div>
      {!v.history.length ? <div className="ops-empty">No changes yet.</div>
        : <ul className="bill-list">{v.history.map((h) => <li key={h.id}><strong>{h.organization}</strong> · {h.label}<small className="nms-sub">{new Date(h.at).toLocaleString("en-GB")}{h.by ? ` · ${h.by}` : ""}</small></li>)}</ul>}
    </section>
  </div>;
}

function ModulePicker({ modules, value, onChange }: { modules: ModuleInfo[]; value: string[]; onChange: (next: string[]) => void }) {
  return <fieldset><span className="field-label">Modules</span>
    <div className="bill-row">{modules.map((m) => <label key={m.key} className="bill-check" title={m.serverOn ? undefined : "Switched off for this whole server (.env)"}>
      <input type="checkbox" checked={m.key === "core" || value.includes(m.key)} disabled={m.key === "core"}
        onChange={(e) => onChange(e.target.checked ? [...value, m.key] : value.filter((k) => k !== m.key))} />
      {m.label}{m.key === "core" ? " (always)" : ""}{!m.serverOn && <small className="nms-sub"> · off on this server</small>}</label>)}</div>
  </fieldset>;
}

function AddOrganization({ modules, onClose, onCreated }: { modules: ModuleInfo[]; onClose: () => void; onCreated: (c: { name: string; email: string; password: string }) => Promise<void> }) {
  const [f, setF] = useState({ name: "", adminName: "", adminEmail: "", modules: ["core", "network", "inventory", "incidents"], sampleData: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await api<{ name: string; admin: { email: string }; password: string }>("/api/platform/organizations", { method: "POST", body: JSON.stringify(f) });
      await onCreated({ name: r.name, email: r.admin.email, password: r.password });
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to add."); } finally { setBusy(false); }
  };
  return <form className="bill-form" onSubmit={(e) => void submit(e)}>
    <div className="bill-form-head"><div><span className="eyebrow">NEW ORGANIZATION</span><h2><Building2 size={15} aria-hidden /> Add organization</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={13} /></button></div>
    <div className="bill-row">
      <label><span className="field-label">Organization name</span><input className="text-input" required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label><span className="field-label">Administrator&apos;s name</span><input className="text-input" required minLength={2} value={f.adminName} onChange={(e) => setF({ ...f, adminName: e.target.value })} /></label>
      <label><span className="field-label">Administrator&apos;s e-mail</span><input className="text-input" type="email" required value={f.adminEmail} onChange={(e) => setF({ ...f, adminEmail: e.target.value })} /></label>
    </div>
    <ModulePicker modules={modules} value={f.modules} onChange={(m) => setF({ ...f, modules: m })} />
    <label className="platform-sample-option"><input type="checkbox" checked={f.sampleData} onChange={(e) => setF({ ...f, sampleData: e.target.checked })} />
      <span><strong>Start with sample data</strong> A small labelled sample (a PoP with equipment, an FDT, three FATs, a store with three stock items) so they can see how the app works. Their administrator removes it in one click when they start on their own network. Leave unticked to start empty.</span></label>
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="bill-row"><button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" /> : <Plus size={13} aria-hidden />} Add organization</button></div>
  </form>;
}

function EditOrganization({ org, modules, isMine, onDone }: { org: Org; modules: ModuleInfo[]; isMine: boolean; onDone: () => Promise<void> }) {
  const [name, setName] = useState(org.name);
  const [chosen, setChosen] = useState(org.modules);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (body: Record<string, unknown>) => {
    setBusy(true); setError("");
    try { await api(`/api/platform/organizations/${org.id}`, { method: "PATCH", body: JSON.stringify(body) }); await onDone(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setBusy(false); }
  };
  const removed = org.modules.filter((m) => !chosen.includes(m));
  return <form className="bill-form" onSubmit={(e) => { e.preventDefault(); if (removed.length && !window.confirm(`Switch off ${removed.length} module(s) for ${org.name}? Their screens and background work stop; the data is kept.`)) return; void save({ name, modules: chosen }); }}>
    <div className="bill-form-head"><div><span className="eyebrow">EDIT</span><h2>{org.name}</h2></div></div>
    <div className="bill-row"><label><span className="field-label">Name</span><input className="text-input" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></label></div>
    <ModulePicker modules={modules} value={chosen} onChange={setChosen} />
    {error && <div className="form-error" role="alert">{error}</div>}
    <div className="bill-row">
      <button type="submit" className="primary-button" disabled={busy}>Save</button>
      {!isMine && (org.suspendedAt
        ? <button type="button" className="soft-button" disabled={busy} onClick={() => void save({ suspended: false })}><Play size={13} aria-hidden /> Resume access</button>
        : <>
          <label><span className="field-label">Reason (optional)</span><input className="text-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
          <button type="button" className="text-action danger-action" disabled={busy} onClick={() => { if (window.confirm(`Suspend ${org.name}? Its staff are signed out and cannot sign in; customers' pages and all background work stop. Data is kept.`)) void save({ suspended: true, ...(reason.trim() ? { reason: reason.trim() } : {}) }); }}><Pause size={13} aria-hidden /> Suspend</button>
        </>)}
    </div>
  </form>;
}
