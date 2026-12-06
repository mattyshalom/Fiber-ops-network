"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Blocks, Building2, ImageUp, LoaderCircle, ShieldCheck, Trash2, Users } from "lucide-react";
import { MODULE_LABELS, MODULES } from "@/lib/module-keys";
import { deviceLabel, METHOD_LABEL, OUTCOME_LABEL } from "@/app/account-security";

type StaffUser = {
  id: string;
  displayName: string;
  email: string;
  role: string;
  isActive: boolean;
  regionIds: string[];
  popIds: string[];
  phoneNumber: string | null;
  whatsappOptIn: boolean;
  fieldMapper: boolean;
};
type Region = { id: string; name: string };
type Pop = { id: string; code: string; name: string };
type RoutingData = { users: StaffUser[]; regions: Region[]; pops: Pop[] };
type Draft = { role: string; regionIds: string[]; popIds: string[]; phoneNumber: string; whatsappOptIn: boolean; fieldMapper: boolean };

const roles = [
  ["NETWORK_PLANNER", "Network Planner"],
  ["NOC_ENGINEER", "NOC Engineer"],
  ["FIELD_SUPERVISOR", "Field Supervisor"],
  ["CUSTOMER_SUPPORT", "Customer Support"],
  ["ENGINEER", "Engineer"],
  ["ACCOUNTS", "Accounts"],
];
const initialDraft = {
  displayName: "",
  email: "",
  password: "",
  role: "ENGINEER",
  regionIds: [] as string[],
  popIds: [] as string[],
};

function humanize(value: string) {
  return value.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function StaffManagementWorkspace({ modules = MODULES, sampleData = false, logoUrl = null }: { modules?: readonly string[]; sampleData?: boolean; logoUrl?: string | null }) {
  const [data, setData] = useState<RoutingData | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [newStaff, setNewStaff] = useState(initialDraft);
  const [resetDrafts, setResetDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState("");
  const [resettingId, setResettingId] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/incidents/routing");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Unable to load staff accounts.");
    setData(body);
    setDrafts(Object.fromEntries(body.users.map((user: StaffUser) => [user.id, {
      role: user.role,
      regionIds: user.regionIds,
      popIds: user.popIds,
      phoneNumber: user.phoneNumber ?? "",
      whatsappOptIn: user.whatsappOptIn,
      fieldMapper: user.fieldMapper,
    }])));
  }, []);

  useEffect(() => {
    let active = true;
    load().catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : "Unable to load staff accounts.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [load]);

  async function createStaff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/incidents/routing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(newStaff),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Unable to create the staff account.");
      setNewStaff(initialDraft);
      await load();
      setNotice(`Account created for ${body.displayName}. Share the password with them securely.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create the staff account.");
    } finally {
      setCreating(false);
    }
  }

  async function saveStaff(event: FormEvent<HTMLFormElement>, user: StaffUser) {
    event.preventDefault();
    const draft = drafts[user.id];
    if (!draft) return;
    setSavingId(user.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/incidents/routing", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, ...draft }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Unable to save staff settings.");
      await load();
      setNotice(`Staff settings saved for ${user.displayName}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save staff settings.");
    } finally {
      setSavingId("");
    }
  }

  async function resetPassword(user: StaffUser) {
    setResettingId(user.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/admin/users/${user.id}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: resetDrafts[user.id] }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Unable to reset the password.");
      setResetDrafts((current) => ({ ...current, [user.id]: "" }));
      setNotice(`Password reset for ${user.displayName}. Share it securely; they can change or keep it after signing in.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to reset the password.");
    } finally {
      setResettingId("");
    }
  }

  async function toggleAccount(user: StaffUser) {
    if (user.isActive && !window.confirm(`Deactivate ${user.displayName}? They will be signed out and unable to sign in until reactivated.`)) return;
    setSavingId(user.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/incidents/routing", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: user.id, role: user.role, isActive: !user.isActive }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `Unable to ${user.isActive ? "deactivate" : "reactivate"} the account.`);
      await load();
      setNotice(`${user.displayName}'s account was ${user.isActive ? "deactivated" : "reactivated"}.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Unable to ${user.isActive ? "deactivate" : "reactivate"} the account.`);
    } finally {
      setSavingId("");
    }
  }

  function updateDraft(userId: string, update: Partial<Draft>) {
    setDrafts((current) => ({
      ...current,
      [userId]: {
        ...current[userId],
        ...update,
        ...(update.phoneNumber !== undefined ? { whatsappOptIn: false } : {}),
        ...(update.role && update.role !== "ENGINEER" ? { regionIds: [], popIds: [], fieldMapper: false } : {}),
      },
    }));
  }

  return <div className="incident-reports-page">
    <div className="section-heading">
      <div><span className="eyebrow">ADMINISTRATION</span><h1>Staff management</h1><p>Create staff logins, assign departments and Engineer coverage, and manage account access.</p></div>
    </div>
    {error && <div className="error-banner incident-report-message" role="alert"><AlertTriangle size={15} />{error}</div>}
    {notice && <div className="incident-notice" role="status">{notice}</div>}
    <OrganizationPanel sampleData={sampleData} logoUrl={logoUrl} onError={setError} />
    <SecurityPanel />
    <section className="incident-routing-admin panel">
      <div className="incident-panel-title"><Blocks size={16} /><div><strong>Your plan</strong><span>Modules switched on for your organization. To add one, ask your FiberOps provider.</span></div></div>
      <ul className="plan-modules">{MODULES.filter((m) => m !== "core").map((m) => <li key={m} className={modules.includes(m) ? "on" : "off"}>{modules.includes(m) ? "✓" : "—"} {MODULE_LABELS[m]}</li>)}</ul>
    </section>
    <section className="incident-routing-admin panel">
      <div className="incident-panel-title"><ShieldCheck size={16} /><div><strong>Create staff account</strong><span>New accounts can pick up tickets from their department dashboard.</span></div></div>
      {data && <form className="incident-routing-user incident-staff-create" onSubmit={createStaff}>
        <label><span className="field-label">Full name</span><input className="text-input" required minLength={2} maxLength={120} value={newStaff.displayName} onChange={(event) => setNewStaff((current) => ({ ...current, displayName: event.target.value }))} disabled={creating} /></label>
        <label><span className="field-label">Email</span><input className="text-input" type="email" required autoComplete="off" value={newStaff.email} onChange={(event) => setNewStaff((current) => ({ ...current, email: event.target.value }))} disabled={creating} /></label>
        <label><span className="field-label">Initial password (12+ characters)</span><input className="text-input" type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={newStaff.password} onChange={(event) => setNewStaff((current) => ({ ...current, password: event.target.value }))} disabled={creating} /></label>
        <label><span className="field-label">Department role</span><select className="select-input" value={newStaff.role} onChange={(event) => setNewStaff((current) => ({ ...current, role: event.target.value, ...(event.target.value !== "ENGINEER" ? { regionIds: [], popIds: [] } : {}) }))} disabled={creating}>{roles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        {newStaff.role === "ENGINEER" && <>
          <label><span className="field-label">Regions covered</span><select className="select-input incident-multi-select" multiple value={newStaff.regionIds} onChange={(event) => setNewStaff((current) => ({ ...current, regionIds: Array.from(event.currentTarget.selectedOptions, (option) => option.value) }))} disabled={creating}>{data.regions.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}</select></label>
          <label><span className="field-label">PoPs covered</span><select className="select-input incident-multi-select" multiple value={newStaff.popIds} onChange={(event) => setNewStaff((current) => ({ ...current, popIds: Array.from(event.currentTarget.selectedOptions, (option) => option.value) }))} disabled={creating}>{data.pops.map((pop) => <option key={pop.id} value={pop.id}>{pop.code} · {pop.name}</option>)}</select></label>
        </>}
        <button type="submit" className="primary-button" disabled={creating}>{creating ? "Creating…" : "Create account"}</button>
      </form>}
    </section>
    <section className="incident-routing-admin panel">
      <div className="incident-panel-title"><Users size={16} /><div><strong>Staff accounts & department coverage</strong><span>Update team roles, Engineer region/PoP eligibility, WhatsApp contacts, or reset a staff password.</span></div></div>
      {loading && !data ? <div className="empty-state"><LoaderCircle size={17} className="spin" /> Loading staff accounts…</div> : !data?.users.length ? <p className="incident-muted">No configurable staff accounts are available.</p> : <div className="incident-routing-users">{data.users.map((user) => {
        const draft = drafts[user.id] ?? {
          role: user.role,
          regionIds: user.regionIds,
          popIds: user.popIds,
          phoneNumber: user.phoneNumber ?? "",
          whatsappOptIn: user.whatsappOptIn,
          fieldMapper: user.fieldMapper,
        };
        const adminUser = user.role === "ORG_ADMIN" || user.role === "PLATFORM_ADMIN";
        return <form className="incident-routing-user" key={user.id} onSubmit={(event) => saveStaff(event, user)}>
          <div className="incident-routing-user-heading"><strong>{user.displayName}</strong><span>{user.email} · <span className={`staff-account-status ${user.isActive ? "active" : "inactive"}`}>{user.isActive ? "Active" : "Inactive"}</span></span></div>
          {!adminUser && <button type="button" className="soft-button" disabled={savingId === user.id} onClick={() => toggleAccount(user)}>{user.isActive ? "Deactivate account" : "Reactivate account"}</button>}
          {adminUser ? <div className="incident-routing-role"><span className="field-label">Role</span><strong>{humanize(user.role)}</strong></div> : <label><span className="field-label">Team role</span><select className="select-input" value={draft.role} onChange={(event) => updateDraft(user.id, { role: event.target.value })} disabled={savingId === user.id}>{roles.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
          {draft.role === "ENGINEER" && <>
            <label><span className="field-label">Regions covered</span><select className="select-input incident-multi-select" multiple value={draft.regionIds} onChange={(event) => updateDraft(user.id, { regionIds: Array.from(event.currentTarget.selectedOptions, (option) => option.value) })} disabled={savingId === user.id}>{data.regions.map((region) => <option key={region.id} value={region.id}>{region.name}</option>)}</select></label>
            <label><span className="field-label">PoPs covered</span><select className="select-input incident-multi-select" multiple value={draft.popIds} onChange={(event) => updateDraft(user.id, { popIds: Array.from(event.currentTarget.selectedOptions, (option) => option.value) })} disabled={savingId === user.id}>{data.pops.map((pop) => <option key={pop.id} value={pop.id}>{pop.code} · {pop.name}</option>)}</select></label>
          </>}
          {draft.role === "ENGINEER" && <label className="incident-whatsapp-consent" title="Add customers and boxes (FDT, FAT, closure, terminal) on the map and correct their positions from the field. Cables, PoPs, renaming, status and deleting stay with planners and administrators."><input type="checkbox" checked={draft.fieldMapper} onChange={(event) => updateDraft(user.id, { fieldMapper: event.target.checked })} disabled={savingId === user.id} /><span>Field mapping: may add customers and boxes on the map and fix their positions (e.g. team lead)</span></label>}
          <label><span className="field-label">WhatsApp number (E.164)</span><input className="text-input" type="tel" inputMode="tel" autoComplete="tel" maxLength={16} pattern="[+][1-9][0-9]{7,14}" title="Use international format, for example +2348012345678." value={draft.phoneNumber} onChange={(event) => updateDraft(user.id, { phoneNumber: event.target.value })} placeholder="+2348012345678" disabled={savingId === user.id} /></label>
          <label className="incident-whatsapp-consent"><input type="checkbox" checked={draft.whatsappOptIn} onChange={(event) => updateDraft(user.id, { whatsappOptIn: event.target.checked })} disabled={savingId === user.id || !draft.phoneNumber} /><span>WhatsApp opt-in confirmed</span></label>
          <button type="submit" className="soft-button" disabled={savingId === user.id}>{savingId === user.id ? "Saving…" : "Save team & alert contacts"}</button>
          {!adminUser && <div className="incident-reset-password">
            <span className="field-label">Reset password (signs the user out everywhere)</span>
            <input className="text-input" type="password" autoComplete="new-password" minLength={12} maxLength={128} placeholder="New temporary password" value={resetDrafts[user.id] ?? ""} onChange={(event) => setResetDrafts((current) => ({ ...current, [user.id]: event.target.value }))} disabled={resettingId === user.id} />
            <button type="button" className="soft-button" disabled={resettingId === user.id || (resetDrafts[user.id] ?? "").length < 12} onClick={() => resetPassword(user)}>{resettingId === user.id ? "Resetting…" : "Reset password"}</button>
          </div>}
        </form>;
      })}</div>}
    </section>
  </div>;
}

/** Logo shown in the top bar, and removal of the sample data a new organization may start with. Changes reload the page so the top bar follows. */
function OrganizationPanel({ sampleData, logoUrl, onError }: { sampleData: boolean; logoUrl: string | null; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const send = async (url: string, init: RequestInit) => {
    setBusy(true); onError("");
    try {
      const response = await fetch(url, init);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "That did not work.");
      window.location.reload();
    } catch (e) {
      onError(e instanceof Error ? e.message : "That did not work.");
      setBusy(false);
    }
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 512 * 1024) { onError("The logo must be 512 KB or smaller."); return; }
    const form = new FormData();
    form.set("logo", file);
    void send("/api/organization/logo", { method: "POST", body: form });
  };
  return <section className="incident-routing-admin panel">
    <div className="incident-panel-title"><Building2 size={16} /><div><strong>Your organization</strong><span>Your logo appears in the top bar for everyone in your organization.</span></div></div>
    <div className="org-logo-row">
      {/* eslint-disable-next-line @next/next/no-img-element -- private per-organization image */}
      <div className="org-logo-preview">{logoUrl ? <img src={logoUrl} alt="Organization logo" /> : <span>No logo</span>}</div>
      <label className={`soft-button ${busy ? "disabled" : ""}`}><ImageUp size={14} /> {logoUrl ? "Replace logo" : "Upload logo"}
        <input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={(e) => upload(e.target.files?.[0])} /></label>
      {logoUrl && <button type="button" className="text-action" disabled={busy} onClick={() => { if (window.confirm("Remove the logo?")) void send("/api/organization/logo", { method: "DELETE" }); }}>Remove</button>}
      <span className="table-secondary">PNG, JPEG or WebP, up to 512 KB. A wide logo on a transparent background looks best.</span>
    </div>
    <BrandColourPicker busy={busy} onPick={(key) => void send("/api/organization/brand", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brandColor: key }) })} />
    {sampleData && <div className="org-sample-row">
      <p><strong>Sample data is loaded.</strong> Your organization started with a small labelled sample (SAMPLE-POP-01, its FDT and FATs, a sample store and three stock items) to show how the app works. Remove it once you start entering your own network.</p>
      <button type="button" className="soft-button danger" disabled={busy} onClick={() => { if (window.confirm("Remove all sample data? Your own records are not touched.")) void send("/api/organization/sample-data", { method: "DELETE" }); }}><Trash2 size={14} /> Remove sample data</button>
    </div>}
  </section>;
}

type SecurityData = { requireTwoFactor: boolean; staff: Array<{ id: string; name: string; role: string; twoFactor: boolean }> };
type OrgSignIn = { id: string; outcome: string; method: string | null; ip: string | null; userAgent: string | null; at: string; user: { id: string; displayName: string; email: string } };
const TWO_FACTOR_ROLES = new Set(["PLATFORM_ADMIN", "ORG_ADMIN", "NOC_ENGINEER"]);

/** Two-step sign-in for the organization and its sign-in history (docs/p13-operations-platform-plan.md T1). */
function SecurityPanel() {
  const [data, setData] = useState<SecurityData | null>(null);
  const [signIns, setSignIns] = useState<OrgSignIn[]>([]);
  const [failedOnly, setFailedOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    const [s, h] = await Promise.all([fetch("/api/organization/security"), fetch(`/api/admin/sign-ins${failedOnly ? "?failed=1" : ""}`)]);
    const [sb, hb] = await Promise.all([s.json(), h.json()]);
    if (!s.ok) throw new Error(sb.error ?? "Unable to load security settings.");
    if (!h.ok) throw new Error(hb.error ?? "Unable to load sign-ins.");
    setData(sb); setSignIns(hb.signIns);
  }, [failedOnly]);
  useEffect(() => { void load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")); }, [load]);

  const act = async (work: () => Promise<Response>, done: string) => {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await work();
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "That did not work.");
      setNotice(done); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); }
    finally { setBusy(false); }
  };
  const setRequired = (requireTwoFactor: boolean) => act(() => fetch("/api/organization/security", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requireTwoFactor }) }),
    requireTwoFactor ? "Two-step sign-in is now required for administrators and NOC engineers. Those without it set it up at their next page load." : "Two-step sign-in is now optional.");
  const reset = (id: string, name: string) => { if (window.confirm(`Clear ${name}'s two-step sign-in? They are signed out and set it up again on their new phone.`)) void act(() => fetch(`/api/admin/users/${id}/two-factor`, { method: "DELETE" }), `${name}'s two-step sign-in was cleared.`); };

  const missing = data?.staff.filter((u) => TWO_FACTOR_ROLES.has(u.role) && !u.twoFactor) ?? [];
  return <section className="incident-routing-admin panel">
    <div className="incident-panel-title"><ShieldCheck size={16} /><div><strong>Security</strong><span>Two-step sign-in (a code from an authenticator app after the password) and who signed in. Each person turns it on with the shield button in the top bar.</span></div></div>
    {!data ? <div className="empty-state"><LoaderCircle size={17} className="spin" /> Loading…</div> : <>
      <label className="incident-whatsapp-consent"><input type="checkbox" checked={data.requireTwoFactor} disabled={busy} onChange={(e) => void setRequired(e.target.checked)} /><span><strong>Require two-step sign-in for administrators and NOC engineers.</strong> These roles will approve and run changes on network equipment. Turning this on needs your own two-step sign-in first.</span></label>
      {data.requireTwoFactor && missing.length > 0 && <p className="table-secondary">Not set up yet (asked at their next page load): {missing.map((u) => u.name).join(", ")}.</p>}
      <div className="security-scroll"><table className="security-table">
        <thead><tr><th>Staff</th><th>Role</th><th>Two-step sign-in</th><th /></tr></thead>
        <tbody>{data.staff.map((u) => <tr key={u.id}>
          <td>{u.name}</td><td>{humanize(u.role)}</td>
          <td><span className={`status-pill ${u.twoFactor ? "good" : TWO_FACTOR_ROLES.has(u.role) && data.requireTwoFactor ? "bad" : ""}`}>{u.twoFactor ? "On" : "Off"}</span></td>
          <td>{u.twoFactor && u.role !== "ORG_ADMIN" && u.role !== "PLATFORM_ADMIN" && <button type="button" className="text-action" disabled={busy} onClick={() => reset(u.id, u.name)}>Reset (lost phone)</button>}</td>
        </tr>)}</tbody>
      </table></div>
      <div className="security-filter"><strong className="field-label">Sign-in history</strong>
        <label className="incident-whatsapp-consent"><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /><span>Failed only</span></label>
        <span className="table-secondary">Last 200, kept 180 days.</span></div>
      <div className="security-scroll"><table className="security-table">
        <thead><tr><th>When</th><th>Who</th><th>Result</th><th>Device</th></tr></thead>
        <tbody>{signIns.length ? signIns.map((s) => <tr key={s.id} className={s.outcome === "SUCCESS" || s.outcome === "CODE_NEEDED" ? "" : "bad"}>
          <td>{new Date(s.at).toLocaleString()}</td>
          <td>{s.user.displayName}<span className="table-secondary">{s.user.email}</span></td>
          <td>{OUTCOME_LABEL[s.outcome] ?? s.outcome}{s.method ? <span className="table-secondary">{METHOD_LABEL[s.method] ?? s.method}</span> : null}</td>
          <td>{deviceLabel(s.userAgent)}{s.ip ? <span className="table-secondary">{s.ip}</span> : null}</td>
        </tr>) : <tr><td colSpan={4} className="table-secondary">No sign-ins recorded yet.</td></tr>}</tbody>
      </table></div>
    </>}
    {notice && <p className="incident-notice" role="status">{notice}</p>}
    {error && <div className="error-banner" role="alert">{error}</div>}
  </section>;
}

/** The organization's brand colour: staff screens and the customers' pages (portal, sign-up, paused) use it. */
function BrandColourPicker({ busy, onPick }: { busy: boolean; onPick: (key: string) => void }) {
  const [v, setV] = useState<{ current: string; presets: Array<{ key: string; label: string; brand: string; strong: string }> } | null>(null);
  useEffect(() => { void fetch("/api/organization/brand", { credentials: "include" }).then((r) => (r.ok ? r.json() : null)).then(setV).catch(() => setV(null)); }, []);
  if (!v) return null;
  return <div className="org-brand-row">
    <span className="field-label">Brand colour</span>
    <div className="org-brand-swatches" role="radiogroup" aria-label="Brand colour">
      {v.presets.map((p) => <button key={p.key} type="button" role="radio" aria-checked={v.current === p.key} disabled={busy || v.current === p.key} className={`org-brand-swatch ${v.current === p.key ? "active" : ""}`}
        title={p.label} onClick={() => onPick(p.key)}><span style={{ background: `linear-gradient(135deg, ${p.brand} 50%, ${p.strong} 50%)` }} aria-hidden /><small>{p.label}</small></button>)}
    </div>
    <span className="table-secondary">Used in the top bar, buttons, links and highlights for everyone in your organization, and on your customers&apos; pages. Every colour keeps text readable in light and dark mode.</span>
  </div>;
}
