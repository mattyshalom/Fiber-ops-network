"use client";

import { useState, type FormEvent } from "react";
import { KeyRound, X } from "lucide-react";

export function AccountPasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  if (!open) return null;

  function close() {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setError("");
    setDone(false);
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }
    setSaving(true);
    try {
      const response = await fetch("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Unable to change your password.");
      setDone(true);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to change your password.");
    } finally {
      setSaving(false);
    }
  }

  return <div className="account-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="account-dialog panel" role="dialog" aria-modal="true" aria-labelledby="account-dialog-title">
      <div className="account-dialog-heading">
        <strong id="account-dialog-title"><KeyRound size={15} /> Change password</strong>
        <button type="button" className="icon-button" aria-label="Close" onClick={close}><X size={16} /></button>
      </div>
      {done ? <div className="account-dialog-body">
        <p className="incident-notice" role="status">Password changed. Your other signed-in devices were signed out.</p>
        <button type="button" className="primary-button" onClick={close}>Done</button>
      </div> : <form className="account-dialog-body" onSubmit={submit}>
        <label><span className="field-label">Current password</span><input className="text-input" type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} disabled={saving} /></label>
        <label><span className="field-label">New password (12+ characters)</span><input className="text-input" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} disabled={saving} /></label>
        <label><span className="field-label">Confirm new password</span><input className="text-input" type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} disabled={saving} /></label>
        {error && <div className="error-banner incident-report-message" role="alert">{error}</div>}
        <div className="account-dialog-actions">
          <button type="button" className="soft-button" onClick={close} disabled={saving}>Cancel</button>
          <button type="submit" className="primary-button" disabled={saving}>{saving ? "Saving…" : "Change password"}</button>
        </div>
      </form>}
    </div>
  </div>;
}

export function PasswordSetByAdminBanner({ onChange }: { onChange: () => void }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  async function keep() {
    setHidden(true);
    await fetch("/api/account/password", { method: "DELETE" }).catch(() => undefined);
  }

  return <div className="account-banner" role="status">
    <span>Your password was set by an administrator. You can choose a private one now, or keep it.</span>
    <button type="button" className="primary-button" onClick={onChange}>Change password</button>
    <button type="button" className="soft-button" onClick={keep}>Keep current password</button>
  </div>;
}
