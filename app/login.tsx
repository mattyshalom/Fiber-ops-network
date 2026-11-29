"use client";

import { useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Cable, Eye, EyeOff, LockKeyhole, MapPin, ShieldCheck, Smartphone } from "lucide-react";

export function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Second step for accounts with two-step sign-in (docs/p13 T1).
  const [step, setStep] = useState<"password" | "code">("password");
  const [code, setCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(step === "code" ? "/api/auth/login/code" : "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(step === "code" ? { code } : { email, password }),
      });
      // A server failure can come back with no body, so don't assume JSON.
      const data = (await response.json().catch(() => null)) as { error?: string; twoFactor?: boolean; restart?: boolean; recoveryCodesLeft?: number | null } | null;
      if (data?.restart) { setStep("password"); setCode(""); setPassword(""); }
      if (response.ok && data?.twoFactor) { setStep("code"); setPassword(""); return; }
      if (response.ok && typeof data?.recoveryCodesLeft === "number") {
        window.alert(`You signed in with a recovery code. ${data.recoveryCodesLeft} left. Make new ones in your security settings (shield button) if you are running low.`);
      }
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
        <div className="login-footer"><ShieldCheck size={15} /> Private workspace · each organization sees only its own data</div>
      </section>
      <section className="login-form-side">
        <form className="login-form" onSubmit={signIn}>
          <div className="login-icon"><LockKeyhole size={20} /></div>
          <span className="eyebrow">WELCOME BACK</span>
          {step === "code" ? <>
          <h2>Enter your code</h2>
          <p className="muted">Open your authenticator app and enter the 6-digit code for FiberOps. Lost your phone? Enter one of your recovery codes.</p>
          <label className="field-label" htmlFor="code">Code</label>
          <div className="password-input">
            <input id="code" type="text" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={20} value={code} onChange={(event) => setCode(event.target.value)} required />
            <span className="icon-button" aria-hidden="true"><Smartphone size={17} /></span>
          </div>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="primary-button login-button" type="submit" disabled={busy || code.trim().length < 6}>{busy ? "Checking…" : "Sign in"}<ArrowRight size={16} /></button>
          <button type="button" className="soft-button" onClick={() => { setStep("password"); setCode(""); setError(""); }}><ArrowLeft size={14} /> Use a different account</button>
          </> : <>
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
          <div className="login-note">Forgot your password? Ask your organization&apos;s administrator to reset it.</div>
          </>}
        </form>
        <span className="login-version">THINKNET FIBEROPS <span>·</span> DEVELOPMENT PREVIEW</span>
      </section>
    </main>
  );
}
