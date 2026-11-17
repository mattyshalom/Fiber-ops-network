"use client";

import { useState, type FormEvent } from "react";
import { ArrowRight, Cable, Eye, EyeOff, LockKeyhole, MapPin, ShieldCheck } from "lucide-react";

export function Login() {
  const [email, setEmail] = useState("demo@thinknet.local");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      // A server failure can come back with no body, so don't assume JSON.
      const data = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        throw new Error(data?.error ?? (response.status >= 500
          ? "The server could not complete sign-in. Please try again in a moment; if it keeps happening, contact your administrator."
          : "Unable to sign in."));
      }
      window.location.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-art">
        <div className="login-brand"><span className="brand-mark"><Cable size={21} /></span><span>thinknet<span className="brand-light"> fiberops</span></span></div>
        <div className="login-art-content">
          <div className="eyebrow"><span className="live-dot" /> NETWORK OPERATIONS PLATFORM</div>
          <h1>See the whole<br /><span>fiber picture.</span></h1>
          <p>Design, document, and operate your network from one clear view.</p>
          <div className="login-map-card">
            <div className="map-grid" />
            <div className="map-line map-line-one" />
            <div className="map-line map-line-two" />
            <span className="map-node node-one"><MapPin size={14} /></span>
            <span className="map-node node-two"><MapPin size={14} /></span>
            <span className="map-node node-three"><MapPin size={14} /></span>
            <span className="map-label label-one">ALAGBOLE PoP</span>
            <span className="map-label label-two">AKUTE · 24F</span>
            <span className="map-label label-three">AJUWON FAT</span>
            <div className="map-card-caption"><span>DEMO NETWORK</span><span>6.68°N &nbsp; 3.59°E</span></div>
          </div>
        </div>
        <div className="login-footer"><ShieldCheck size={15} /> Private workspace · synthetic demonstration data only</div>
      </section>
      <section className="login-form-side">
        <form className="login-form" onSubmit={signIn}>
          <div className="login-icon"><LockKeyhole size={20} /></div>
          <span className="eyebrow">WELCOME BACK</span>
          <h2>Sign in to FiberOps</h2>
          <p className="muted">Use your organization account to continue.</p>
          <label className="field-label" htmlFor="email">Email address</label>
          <input id="email" className="text-input" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} required />
          <label className="field-label" htmlFor="password">Password</label>
          <div className="password-input">
            <input id="password" type={showPassword ? "text" : "password"} autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
            <button type="button" className="icon-button" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>
          </div>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="primary-button login-button" type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}<ArrowRight size={16} /></button>
          <div className="login-note">Local demo account is configured by your operator.<br />Set <code>DEMO_EMAIL</code> and <code>DEMO_PASSWORD</code> in your environment.</div>
        </form>
        <span className="login-version">THINKNET FIBEROPS <span>·</span> DEVELOPMENT PREVIEW</span>
      </section>
    </main>
  );
}
