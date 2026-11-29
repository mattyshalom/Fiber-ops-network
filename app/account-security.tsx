"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Copy, LoaderCircle, ShieldCheck, X } from "lucide-react";

/**
 * Your security settings (docs/p13-operations-platform-plan.md T1): two-step sign-in with an
 * authenticator app, recovery codes, and your recent sign-ins. With `required`, the dialog
 * cannot be closed until two-step sign-in is on (your organization requires it for your role).
 */

type Status = { enabled: boolean; enabledAt: string | null; recoveryCodesLeft: number; required: boolean };
type Setup = { secret: string; uri: string; qr: string };
type SignIn = { id: string; outcome: string; method: string | null; ip: string | null; userAgent: string | null; at: string };

export const OUTCOME_LABEL: Record<string, string> = {
  SUCCESS: "Signed in", WRONG_PASSWORD: "Wrong password", LOCKED_OUT: "Blocked (too many attempts)", INACTIVE: "Account deactivated",
  ORG_SUSPENDED: "Organization paused", CODE_NEEDED: "Password right, code asked", WRONG_CODE: "Wrong code",
};
export const METHOD_LABEL: Record<string, string> = { PASSWORD: "password", AUTHENTICATOR: "password + app code", RECOVERY_CODE: "password + recovery code" };

/** A short description of the browser from its user agent. */
export function deviceLabel(ua: string | null) {
  if (!ua) return "Unknown device";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iPhone / iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : /curl|node|python/i.test(ua) ? "Script" : "Browser";
  return os ? `${browser} on ${os}` : browser;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "That did not work.");
  return body as T;
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return <div className="account-dialog-body">
    <p className="incident-notice" role="status"><strong>Save these recovery codes now.</strong> Each one signs you in once if you lose your phone. They are not shown again.</p>
    <ol className="recovery-codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ol>
    <div className="account-dialog-actions">
      <button type="button" className="soft-button" onClick={() => { void navigator.clipboard?.writeText(codes.join("\n")).then(() => setCopied(true)); }}><Copy size={14} /> {copied ? "Copied" : "Copy"}</button>
      <button type="button" className="primary-button" onClick={onDone}>I saved them</button>
    </div>
  </div>;
}

export function AccountSecurityDialog({ open, required = false, onClose }: { open: boolean; required?: boolean; onClose: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [signIns, setSignIns] = useState<SignIn[]>([]);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [mode, setMode] = useState<"view" | "disable" | "renew">("view");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const [s, h] = await Promise.all([call<Status>("/api/account/two-factor"), call<{ signIns: SignIn[] }>("/api/account/sign-ins")]);
    setStatus(s); setSignIns(h.signIns);
  }, []);
  useEffect(() => { if (open) void load().catch((e) => setError(e instanceof Error ? e.message : "Unable to load.")); }, [open, load]);

  if (!open) return null;
  const locked = required && !status?.enabled; // cannot be closed until it is on
  const close = () => { if (locked) return; setSetup(null); setCodes(null); setMode("view"); setCode(""); setPassword(""); setError(""); onClose(); };
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(""); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); } finally { setBusy(false); } };

  const start = () => run(async () => { setSetup(await call<Setup>("/api/account/two-factor", { method: "POST", body: JSON.stringify({ action: "start" }) })); setCode(""); });
  const confirm = (event: FormEvent) => { event.preventDefault(); void run(async () => {
    const r = await call<{ recoveryCodes: string[] }>("/api/account/two-factor", { method: "POST", body: JSON.stringify({ action: "confirm", code }) });
    setCodes(r.recoveryCodes); setSetup(null); setCode(""); await load();
  }); };
  const submitWithPassword = (event: FormEvent) => { event.preventDefault(); void run(async () => {
    const r = await call<{ recoveryCodes?: string[] }>("/api/account/two-factor", { method: "POST", body: JSON.stringify({ action: mode === "disable" ? "disable" : "recovery-codes", password, code }) });
    if (r.recoveryCodes) setCodes(r.recoveryCodes);
    setMode("view"); setPassword(""); setCode(""); await load();
  }); };

  return <div className="account-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="account-dialog account-security panel" role="dialog" aria-modal="true" aria-labelledby="security-dialog-title">
      <div className="account-dialog-heading">
        <strong id="security-dialog-title"><ShieldCheck size={15} /> Security</strong>
        {!locked && <button type="button" className="icon-button" aria-label="Close" onClick={close}><X size={16} /></button>}
      </div>
      {codes ? <RecoveryCodes codes={codes} onDone={() => setCodes(null)} /> : !status ? <div className="account-dialog-body"><span className="empty-state"><LoaderCircle size={15} className="spin" /> Loading…</span>{error && <div className="error-banner" role="alert">{error}</div>}</div> : <div className="account-dialog-body">
        {locked && <p className="incident-notice" role="status">Your organization requires two-step sign-in for your role. Set it up to continue.</p>}
        <div className="security-status">
          <span className={`status-pill ${status.enabled ? "good" : "neutral"}`}>{status.enabled ? "Two-step sign-in is on" : "Two-step sign-in is off"}</span>
          {status.enabled && <span className="table-secondary">Since {new Date(status.enabledAt!).toLocaleDateString()} · {status.recoveryCodesLeft} recovery code{status.recoveryCodesLeft === 1 ? "" : "s"} left</span>}
        </div>
        {!status.enabled && !setup && <>
          <p className="table-secondary">After your password, FiberOps will ask for a 6-digit code from an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, Authy or similar). Someone who learns your password still cannot sign in.</p>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void start()}>{busy ? "Preparing…" : "Set up two-step sign-in"}</button>
        </>}
        {setup && <form className="security-setup" onSubmit={confirm}>
          <p className="table-secondary"><strong>1.</strong> In the authenticator app, add an account and scan this code.</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- data URL made by the server */}
          <img className="security-qr" src={setup.qr} alt="QR code for the authenticator app" width={180} height={180} />
          <p className="table-secondary">Cannot scan? Choose &quot;enter a setup key&quot; and type: <code className="security-key">{setup.secret}</code></p>
          <label><span className="field-label"><strong>2.</strong> Enter the 6-digit code the app shows</span><input className="text-input" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} required /></label>
          <div className="account-dialog-actions">
            <button type="button" className="soft-button" onClick={() => setSetup(null)} disabled={busy}>Cancel</button>
            <button type="submit" className="primary-button" disabled={busy || code.replace(/\s/g, "").length < 6}>{busy ? "Checking…" : "Turn on"}</button>
          </div>
        </form>}
        {status.enabled && mode === "view" && <div className="account-dialog-actions security-actions">
          <button type="button" className="soft-button" onClick={() => setMode("renew")}>New recovery codes</button>
          {!status.required && <button type="button" className="soft-button danger" onClick={() => setMode("disable")}>Turn off</button>}
        </div>}
        {status.enabled && mode !== "view" && <form className="security-setup" onSubmit={submitWithPassword}>
          <p className="table-secondary">{mode === "disable" ? "Turning it off means your password alone signs you in." : "Your old recovery codes stop working."} Confirm with your password and a code from the app.</p>
          <label><span className="field-label">Password</span><input className="text-input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
          <label><span className="field-label">Code from the app</span><input className="text-input" inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} required /></label>
          <div className="account-dialog-actions">
            <button type="button" className="soft-button" onClick={() => { setMode("view"); setPassword(""); setCode(""); }} disabled={busy}>Cancel</button>
            <button type="submit" className={`primary-button ${mode === "disable" ? "danger" : ""}`} disabled={busy}>{busy ? "Checking…" : mode === "disable" ? "Turn off" : "Make new codes"}</button>
          </div>
        </form>}
        {error && <div className="error-banner incident-report-message" role="alert">{error}</div>}
        <div className="security-history">
          <span className="field-label">Your recent sign-ins</span>
          {!signIns.length ? <span className="table-secondary">None recorded yet.</span> : <ul>{signIns.slice(0, 10).map((s) => <li key={s.id} className={s.outcome === "SUCCESS" ? "" : s.outcome === "CODE_NEEDED" ? "muted" : "bad"}>
            <span>{new Date(s.at).toLocaleString()}</span>
            <span>{OUTCOME_LABEL[s.outcome] ?? s.outcome}{s.method ? ` (${METHOD_LABEL[s.method] ?? s.method})` : ""}</span>
            <span className="table-secondary">{deviceLabel(s.userAgent)}{s.ip ? ` · ${s.ip}` : ""}</span>
          </li>)}</ul>}
          <span className="table-secondary">A sign-in you do not recognise? Change your password and tell your administrator.</span>
        </div>
      </div>}
    </div>
  </div>;
}
