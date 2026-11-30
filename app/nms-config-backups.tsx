"use client";

import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Download, FileClock, KeyRound, LoaderCircle, RefreshCw, X } from "lucide-react";

/**
 * Configuration backup (docs/p13-operations-platform-plan.md T7): which devices are backed up each
 * night, their versions, what changed (secrets masked), "Back up now", and marking a change as
 * reviewed (clears its alarm). Reads only: nothing is changed on any device.
 */

type Latest = { id: string; takenAt: string; lastSeenAt: string; added: number | null; removed: number | null; reviewedAt: string | null; lines: number } | null;
type Device = { id: string; name: string; kind: string; vendor: string | null; model: string | null; state: string; configBackup: boolean; configBackupAt: string | null; configBackupError: string | null;
  cliProtocol: string | null; cliPort: number | null; cliCredentialHint: string | null; method: string; methodLabel: string; needs: string; loginOk: boolean; versions: number; latest: Latest; unreviewed: number; pending: boolean };
type Data = { me: { canManage: boolean; twoFactor: boolean }; devices: Device[] };
type Version = { id: string; method: string; trigger: string; takenAt: string; lastSeenAt: string; lines: number; bytes: number; added: number | null; removed: number | null; reviewedAt: string | null };
type DiffLine = { op: " " | "+" | "-"; text: string; a?: number; b?: number };
type Detail = { id: string; device: string; takenAt: string; lastSeenAt: string; lines: number; text: string; against: { id: string; takenAt: string } | null; diff: { added: number; removed: number; hunks: Array<{ aStart: number; bStart: number; lines: DiffLine[] }> } | null };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "never");

export function ConfigBackupPanel({ canOperate, onClose }: { canOperate: boolean; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [login, setLogin] = useState<{ device: Device; port: string; username: string; password: string; enablePassword: string; insecureTls: boolean } | null>(null);
  const load = useCallback(async () => { try { setData(await call<Data>("/api/nms/config-backups")); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); } }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 20_000); return () => clearInterval(t); }, [load]);
  const act = async (body: Record<string, unknown>, done: string) => {
    setError(""); setNote("");
    try { await call("/api/nms/config-backups", { method: "POST", body: JSON.stringify(body) }); setNote(done); await load(); return true; } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); return false; }
  };
  const saveLogin = async (e: FormEvent) => {
    e.preventDefault(); if (!login) return;
    const ok = await act({ action: "login", deviceId: login.device.id, login: { protocol: login.device.needs, port: Number(login.port) || undefined, username: login.username, password: login.password,
      ...(login.device.needs === "TELNET" ? { enablePassword: login.enablePassword || null } : { insecureTls: login.insecureTls }) } }, "Login saved (encrypted; it is not shown again).");
    if (ok) setLogin(null);
  };
  const manage = !!data?.me.canManage;

  return <section className="panel ops-panel nms-bw nms-backup" aria-label="Configuration backups">
    <div className="ops-panel-heading"><div><span className="eyebrow">CONFIGURATION</span><h2>Backups</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <p className="nms-hint">Each device with backup on is read once a night (01:00–05:00): MikroTik routers through the RouterOS REST API (<code>/export</code>), VSOL OLTs over Telnet (<code>show running-config</code>). Nothing is changed on the device. A new version is kept only when something changed, and a warning alarm opens until someone reviews it.</p>
    {error && <div className="form-error">{error}</div>}{note && <div className="nms-prov-done"><Check size={13} aria-hidden /> {note}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>
      : !data.devices.length ? <div className="ops-empty">No MikroTik routers or VSOL OLTs are monitored yet.</div>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Device</th><th>Login</th><th>Nightly backup</th><th>Last read</th><th>Latest version</th><th></th></tr></thead>
        <tbody>{data.devices.map((d) => <Fragment key={d.id}>
          <tr className={open === d.id ? "selected" : ""}>
            <td><strong>{d.name}</strong><small className="nms-sub">{[d.vendor, d.model].filter(Boolean).join(" ")} · {d.methodLabel}</small></td>
            <td>{d.loginOk ? <><KeyRound size={11} aria-hidden /> {d.cliCredentialHint}</> : <span className="nms-sub">{d.needs === "REST" ? "REST API login needed" : "Telnet login needed"}</span>}
              {manage && <button type="button" className="text-action" onClick={() => setLogin({ device: d, port: String(d.cliProtocol === d.needs && d.cliPort ? d.cliPort : d.needs === "REST" ? 443 : 23), username: "", password: "", enablePassword: "", insecureTls: true })}>{d.loginOk ? "Replace" : "Add"}</button>}</td>
            <td>{d.configBackup ? <span className="bill-status tone-ok">On</span> : <span className="bill-status tone-none">Off</span>}
              {manage && <button type="button" className="text-action" disabled={!d.loginOk && !d.configBackup} title={d.loginOk ? "" : "Save the login first"} onClick={() => void act({ action: "enable", deviceId: d.id, enabled: !d.configBackup }, d.configBackup ? `Backup off for ${d.name}.` : `Backup on for ${d.name}: it is read tonight, or press Back up now.`)}>{d.configBackup ? "Turn off" : "Turn on"}</button>}</td>
            <td><small>{d.pending ? <><LoaderCircle size={11} className="spin" aria-hidden /> reading…</> : when(d.configBackupAt)}</small>{d.configBackupError && <small className="nms-sub tone-bad-ink">{d.configBackupError}</small>}</td>
            <td>{d.latest ? <><small>{when(d.latest.takenAt)} · {d.versions} version{d.versions === 1 ? "" : "s"}</small>
              {d.latest.added !== null && <small className="nms-sub"><span className="nms-diff-add">+{d.latest.added}</span> <span className="nms-diff-del">−{d.latest.removed}</span></small>}
              {d.unreviewed > 0 && <small className="nms-sub tone-warn-ink">{d.unreviewed} change{d.unreviewed === 1 ? "" : "s"} to review</small>}</> : <small className="nms-sub">none yet</small>}</td>
            <td className="nms-ipam-actions">
              {d.versions > 0 && <button type="button" className="text-action" onClick={() => setOpen(open === d.id ? null : d.id)} aria-expanded={open === d.id}><FileClock size={12} /> {open === d.id ? "Close" : "Versions"}</button>}
              {canOperate && d.configBackup && <button type="button" className="text-action" disabled={d.pending} onClick={() => void act({ action: "now", deviceId: d.id }, `${d.name} will be read within a minute.`)}><RefreshCw size={12} /> Back up now</button>}
              {canOperate && d.unreviewed > 0 && <button type="button" className="text-action" onClick={() => void act({ action: "review", deviceId: d.id }, `Changes on ${d.name} marked reviewed.`)}><Check size={12} /> Reviewed</button>}
            </td>
          </tr>
          {open === d.id && <tr><td colSpan={6}><Versions device={d} canDownload={manage && data.me.twoFactor} /></td></tr>}
        </Fragment>)}</tbody></table></div>}

    {login && <form className="nms-prov-form" onSubmit={(e) => void saveLogin(e)}>
      <div className="nms-prov-wide"><strong>{login.device.name}: {login.device.needs === "REST" ? "RouterOS REST API login" : "Telnet login"}</strong>
        <p className="nms-hint">{login.device.needs === "REST"
          ? "On the router: /ip service enable www-ssl, and a user in a group with read, api and rest-api rights only (no write). The export hides passwords as RouterOS does by default."
          : "A read-only CLI user is enough for show running-config. Telnet sends the password unencrypted: only over the management network."} Stored encrypted; never shown again.</p></div>
      <label><span className="field-label">Port</span><input className="text-input" inputMode="numeric" value={login.port} onChange={(e) => setLogin({ ...login, port: e.target.value.replace(/\D/g, "") })} /></label>
      <label><span className="field-label">User name</span><input className="text-input" autoComplete="off" value={login.username} onChange={(e) => setLogin({ ...login, username: e.target.value })} /></label>
      <label><span className="field-label">Password</span><input className="text-input" type="password" autoComplete="new-password" value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} /></label>
      {login.device.needs === "TELNET"
        ? <label><span className="field-label">Enable password (if different)</span><input className="text-input" type="password" autoComplete="new-password" value={login.enablePassword} onChange={(e) => setLogin({ ...login, enablePassword: e.target.value })} /></label>
        : <label className="nms-check"><input type="checkbox" checked={login.insecureTls} onChange={(e) => setLogin({ ...login, insecureTls: e.target.checked })} /> Accept the router&apos;s own certificate</label>}
      <div className="form-actions nms-prov-wide">
        {login.device.loginOk && <button type="button" className="text-action" onClick={() => { if (window.confirm(`Remove the saved login for ${login.device.name}? Its backup is turned off too.`)) void act({ action: "login", deviceId: login.device.id, login: null }, "Login removed.").then(() => setLogin(null)); }}>Remove login</button>}
        <button type="button" className="soft-button" onClick={() => setLogin(null)}>Cancel</button><button type="submit" className="primary-button">Save login</button></div>
    </form>}
  </section>;
}

function Versions({ device, canDownload }: { device: Device; canDownload: boolean }) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [mode, setMode] = useState<"changes" | "full">("changes");
  const [error, setError] = useState("");
  useEffect(() => {
    call<{ versions: Version[] }>(`/api/nms/config-backups?deviceId=${device.id}`).then((r) => { setVersions(r.versions); if (r.versions[0]) void show(r.versions[0].id); }).catch((e) => setError(e.message));
  }, [device.id, device.latest?.id]);
  const show = async (id: string) => { try { setDetail(await call<Detail>(`/api/nms/config-backups/${id}`)); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); } };
  if (!versions) return error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>;
  return <div className="nms-backup-detail">
    <div className="nms-backup-versions">{versions.map((v) => <button key={v.id} type="button" className={`nms-chip ${detail?.id === v.id ? "active" : ""}`} onClick={() => void show(v.id)}>
      {new Date(v.takenAt).toLocaleDateString()} {new Date(v.takenAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      {v.added !== null ? <> <span className="nms-diff-add">+{v.added}</span> <span className="nms-diff-del">−{v.removed}</span></> : " · first"}{!v.reviewedAt && " ·  to review"}</button>)}</div>
    {error && <div className="form-error">{error}</div>}
    {detail && <>
      <div className="nms-backup-head">
        <small>Read {when(detail.takenAt)}; unchanged until {when(detail.lastSeenAt)} · {detail.lines} lines{detail.against ? ` · compared with ${when(detail.against.takenAt)}` : ""}</small>
        <span className="nms-backup-modes">
          <button type="button" className={`nms-chip ${mode === "changes" ? "active" : ""}`} onClick={() => setMode("changes")} disabled={!detail.diff}>Changes</button>
          <button type="button" className={`nms-chip ${mode === "full" || !detail.diff ? "active" : ""}`} onClick={() => setMode("full")}>Full text</button>
          {canDownload && <a className="text-action" href={`/api/nms/config-backups/${detail.id}?raw=1`}><Download size={12} /> Download (with secrets)</a>}
        </span>
      </div>
      {mode === "changes" && detail.diff ? (detail.diff.hunks.length ? <pre className="nms-backup-text nms-backup-diff">{detail.diff.hunks.map((h, i) => <Fragment key={i}>
        <span className="nms-diff-hunk">@@ line {h.bStart} @@{"\n"}</span>
        {h.lines.map((l, j) => <span key={j} className={l.op === "+" ? "nms-diff-add" : l.op === "-" ? "nms-diff-del" : ""}>{l.op} {l.text}{"\n"}</span>)}
      </Fragment>)}</pre> : <div className="ops-empty">No difference after masking secrets (only a secret changed).</div>)
        : <pre className="nms-backup-text">{detail.text}</pre>}
      <p className="nms-hint">Passwords, secrets, keys and SNMP communities are shown as ••••.</p>
    </>}
  </div>;
}
