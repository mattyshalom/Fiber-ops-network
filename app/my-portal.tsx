"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

/** Client parts of the customer page (docs/p9-billing.md §17): sign-in and actions. */

async function post<T>(path: string, body: unknown, method = "POST"): Promise<T> {
  const r = await fetch(path, { method, credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Something went wrong. Please try again.");
  return d as T;
}
const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

export function PortalSignIn({ orgId, telegramLink }: { orgId: string; telegramLink: string | null }) {
  const router = useRouter();
  const [step, setStep] = useState<"account" | "code">("account");
  const [account, setAccount] = useState("");
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ask = async (e?: FormEvent) => {
    e?.preventDefault(); setBusy(true); setError("");
    try { const r = await post<{ message: string }>(`/api/my/${orgId}/code`, { accountRef: account }); setMessage(r.message); setStep("code"); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to send a code."); } finally { setBusy(false); }
  };
  const verify = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { await post(`/api/my/${orgId}/verify`, { accountRef: account, code }); router.refresh(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to sign in."); setBusy(false); }
  };
  return step === "account"
    ? <form className="my-form" onSubmit={(e) => void ask(e)}>
        <p>Sign in to see your plan, pay, and download receipts.</p>
        <label><span className="my-label">Account number</span><input className="text-input" autoComplete="username" autoFocus required value={account} onChange={(e) => setAccount(e.target.value)} placeholder="As on your invoice or WhatsApp messages" /></label>
        <button type="submit" className="primary-button" disabled={busy || !account.trim()}>{busy ? "Sending…" : "Send me a code"}</button>
        {error && <p className="form-error" role="alert">{error}</p>}
        {telegramLink && <p className="my-sub my-telegram-hint">Get your codes on <strong>Telegram</strong> (free): <a href={telegramLink} target="_blank" rel="noreferrer">open our Telegram bot</a> and tap <em>Share my phone number</em> once. Use the number on your account.</p>}
      </form>
    : <form className="my-form" onSubmit={(e) => void verify(e)}>
        <p>{message}</p>
        <label><span className="my-label">6-digit code</span><input className="text-input my-code" inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} /></label>
        <button type="submit" className="primary-button" disabled={busy || code.replace(/\D/g, "").length !== 6}>{busy ? "Checking…" : "Sign in"}</button>
        <p className="my-sub"><button type="button" className="text-action" onClick={() => void ask()} disabled={busy}>Send a new code</button> · <button type="button" className="text-action" onClick={() => { setStep("account"); setCode(""); setError(""); }}>Use another account number</button></p>
        {error && <p className="form-error" role="alert">{error}</p>}
      </form>;
}

export function PortalActions({ orgId, canPayOnline, owedKobo, hasEmail, bankAccount, email, whatsappOptIn, phoneMasked, whatsappAvailable, telegramConnected, telegramLink, preview }: {
  orgId: string; canPayOnline: boolean; owedKobo: number; hasEmail: boolean; bankAccount: { accountNumber: string | null; bankName: string | null; accountName: string | null } | null;
  email: string | null; whatsappOptIn: boolean; phoneMasked: string | null; whatsappAvailable: boolean; telegramConnected: boolean; telegramLink: string | null; preview: boolean;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState(owedKobo > 0 ? String(owedKobo / 100) : "");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [prefs, setPrefs] = useState({ email: email ?? "", whatsappOptIn });
  const [saved, setSaved] = useState("");
  const pay = async (e: FormEvent) => {
    e.preventDefault(); setBusy("pay"); setError("");
    try { const r = await post<{ url: string }>(`/api/my/${orgId}/pay`, { action: "link", amountKobo: Math.round(Number(amount) * 100) }); window.location.href = r.url; }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to start the payment."); setBusy(""); }
  };
  const account = async () => {
    setBusy("account"); setError("");
    try { await post(`/api/my/${orgId}/pay`, { action: "account" }); router.refresh(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to get an account number."); } finally { setBusy(""); }
  };
  const savePrefs = async (e: FormEvent) => {
    e.preventDefault(); setBusy("prefs"); setError(""); setSaved("");
    try { await post(`/api/my/${orgId}/preferences`, { ...(prefs.email.trim() ? { email: prefs.email.trim() } : {}), whatsappOptIn: prefs.whatsappOptIn }, "PATCH"); setSaved("Saved."); router.refresh(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save."); } finally { setBusy(""); }
  };
  const disconnectTelegram = async () => {
    setBusy("telegram"); setError(""); setSaved("");
    try { await post(`/api/my/${orgId}/preferences`, { telegram: false }, "PATCH"); setSaved("Telegram disconnected."); router.refresh(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to disconnect."); } finally { setBusy(""); }
  };
  const signOut = async (everywhere: boolean) => { await post(`/api/my/${orgId}/logout${everywhere ? "?everywhere=1" : ""}`, {}).catch(() => {}); router.refresh(); };
  return <div className="my-actions">
    {canPayOnline && <>
      {hasEmail
        ? <form className="my-pay" onSubmit={(e) => void pay(e)}>
            <label><span className="my-label">Amount (₦)</span><input className="text-input" type="number" min={100} step="0.01" required value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <button type="submit" className="primary-button" disabled={!!busy}>{busy === "pay" ? "Opening Paystack…" : `Pay ${amount ? naira(Math.round(Number(amount) * 100)) : ""} online`}</button>
          </form>
        : <p className="my-note">Add your e-mail address below to pay online.</p>}
      {bankAccount?.accountNumber
        ? <p className="my-bank">Or transfer any amount to your own account number: <strong className="my-mono">{bankAccount.accountNumber}</strong> · {bankAccount.bankName} · {bankAccount.accountName}. It is credited automatically.</p>
        : hasEmail && <button type="button" className="text-action" onClick={() => void account()} disabled={!!busy}>{busy === "account" ? "Getting your account number…" : "Get my own bank account number for transfers"}</button>}
    </>}
    {!canPayOnline && <p className="my-note">Online payment is not available yet. Pay through your usual channel; your service updates as soon as the payment is recorded.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}

    <details className="my-prefs">
      <summary>Messages and sign-out</summary>
      <form onSubmit={(e) => void savePrefs(e)}>
        <label><span className="my-label">E-mail (receipts, reminders, online payment)</span><input className="text-input" type="email" value={prefs.email} onChange={(e) => setPrefs({ ...prefs, email: e.target.value })} /></label>
        <div className="my-telegram">{telegramConnected
          ? <span>✅ <strong>Telegram connected</strong>: codes and messages come there. {!preview && <button type="button" className="text-action" onClick={() => void disconnectTelegram()} disabled={!!busy}>Disconnect</button>}</span>
          : telegramLink ? <span>Get codes, receipts and reminders on <strong>Telegram</strong> (free): <a href={telegramLink} target="_blank" rel="noreferrer">connect</a>, then tap <em>Share my phone number</em>{phoneMasked ? ` (use ${phoneMasked})` : ""}.</span> : null}</div>
        {whatsappAvailable && <label className="my-check"><input type="checkbox" checked={prefs.whatsappOptIn} onChange={(e) => setPrefs({ ...prefs, whatsappOptIn: e.target.checked })} disabled={!phoneMasked} /> Send me reminders and receipts on WhatsApp{phoneMasked ? ` (${phoneMasked})` : " (no phone number on your account — contact us to add it)"}</label>}
        <button type="submit" className="primary-button" disabled={!!busy}>Save</button> {saved && <span className="my-sub">{saved}</span>}
      </form>
      <p className="my-sub"><button type="button" className="text-action" onClick={() => void signOut(false)}>Sign out</button> · <button type="button" className="text-action" onClick={() => void signOut(true)}>Sign out on every device</button></p>
    </details>
  </div>;
}

/** Shown to staff using "View as customer": read-only, ends with the button or after an hour. */
export function PreviewBanner({ orgId, name }: { orgId: string; name: string }) {
  const end = async () => { await post(`/api/my/${orgId}/logout`, {}).catch(() => {}); window.close(); window.location.href = "/"; };
  return <p className="my-note my-preview" role="status"><strong>Staff preview</strong> — this is {name}&apos;s page exactly as they see it. Paying and changing settings are turned off. <button type="button" className="text-action" onClick={() => void end()}>End preview</button></p>;
}

/** Live traffic: the open session and current speed, refreshed every 5 seconds while the tab is visible. */
type Live = { username: string; plan: string; online: false } | { username: string; plan: string; online: true; since: string; ip: string | null; planDownBps: number; planUpBps: number; sessionDown: number; sessionUp: number; averageDownBps: number; averageUpBps: number; live: { downBps: number; upBps: number } | null; updatedAt: string };
const mbps = (bps: number) => (bps >= 1e9 ? `${(bps / 1e9).toFixed(2)} Gb/s` : bps >= 1e6 ? `${(bps / 1e6).toFixed(1)} Mb/s` : `${Math.round(bps / 1e3)} kb/s`);
const gbytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.round(b / 1e6)} MB`);

export function LiveTraffic({ orgId }: { orgId: string }) {
  const [data, setData] = useState<Live[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try { const r = await fetch(`/api/my/${orgId}/live`, { credentials: "include", cache: "no-store" }); if (!r.ok) throw new Error(); if (!stop) { setData(await r.json()); setError(""); } }
      catch { if (!stop) setError("Live figures are not available right now."); }
    };
    void tick();
    const t = setInterval(() => void tick(), 5000);
    return () => { stop = true; clearInterval(t); };
  }, [orgId]);
  return <section className="my-panel">
    <h2 className="my-h2">Live traffic</h2>
    {!data ? <p className="my-sub">{error || "Loading…"}</p> : !data.length ? <p className="my-sub">No internet login on this account.</p> : data.map((s) => !s.online
      ? <p key={s.username} className="my-sub">{s.plan}: offline. If your router is on and still offline, check the cables or open a support request.</p>
      : <div key={s.username} className="my-live">
          <div className="my-live-figs">
            <div><span className="my-label">Download now</span><strong>{mbps(s.live?.downBps ?? s.averageDownBps)}</strong><Meter value={s.live?.downBps ?? s.averageDownBps} max={s.planDownBps} /></div>
            <div><span className="my-label">Upload now</span><strong>{mbps(s.live?.upBps ?? s.averageUpBps)}</strong><Meter value={s.live?.upBps ?? s.averageUpBps} max={s.planUpBps} /></div>
          </div>
          <p className="my-sub">{s.live ? "Live from your connection, every 5 seconds." : "Average since you connected (live speed shows once your provider enables it)."} Plan: {mbps(s.planDownBps)} down / {mbps(s.planUpBps)} up. This session: {gbytes(s.sessionDown)} down, {gbytes(s.sessionUp)} up since {new Date(s.since).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" })}{s.ip ? ` · address ${s.ip}` : ""}.</p>
        </div>)}
  </section>;
}
function Meter({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return <div className="my-bar small" role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={`${Math.round(pct)} % of your plan`}><span className="tone-ok" style={{ width: `${pct}%` }} /></div>;
}

/** Speed test to this server: latency, download, upload. */
export function SpeedTest({ orgId, planDownBps, planUpBps }: { orgId: string; planDownBps: number; planUpBps: number }) {
  const [state, setState] = useState<{ phase: "idle" | "ping" | "down" | "up" | "done" | "error"; pingMs?: number; downBps?: number; upBps?: number; error?: string }>({ phase: "idle" });
  const run = async () => {
    try {
      setState({ phase: "ping" });
      const pings: number[] = [];
      for (let i = 0; i < 5; i++) { const t = performance.now(); const r = await fetch(`/api/my/${orgId}/speedtest?ping=1&n=${i}-${Date.now()}`, { cache: "no-store", credentials: "include" }); if (!r.ok) throw new Error(r.status === 429 ? "You have run several tests; try again in a few minutes." : "The test could not start."); pings.push(performance.now() - t); }
      const pingMs = Math.round([...pings].sort((a, b) => a - b)[Math.floor(pings.length / 2)]);
      setState({ phase: "down", pingMs });
      const mb = planDownBps >= 100e6 ? 25 : 10;
      const t0 = performance.now();
      const res = await fetch(`/api/my/${orgId}/speedtest?mb=${mb}&t=${Date.now()}`, { cache: "no-store", credentials: "include" });
      if (!res.ok || !res.body) throw new Error(res.status === 429 ? "You have run several tests; try again in a few minutes." : "Download test failed.");
      const reader = res.body.getReader(); let got = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.length; }
      const downBps = (got * 8) / ((performance.now() - t0) / 1000);
      setState({ phase: "up", pingMs, downBps });
      const payload = new Uint8Array((planUpBps >= 50e6 ? 10 : 4) * 1024 * 1024); crypto.getRandomValues(payload.subarray(0, 65536));
      const t1 = performance.now();
      const up = await fetch(`/api/my/${orgId}/speedtest`, { method: "POST", body: payload, credentials: "include", cache: "no-store" });
      if (!up.ok) throw new Error(up.status === 429 ? "You have run several tests; try again in a few minutes." : "Upload test failed.");
      const { bytes } = await up.json() as { bytes: number };
      setState({ phase: "done", pingMs, downBps, upBps: (bytes * 8) / ((performance.now() - t1) / 1000) });
    } catch (e) { setState({ phase: "error", error: e instanceof Error ? e.message : "The test failed." }); }
  };
  const busy = state.phase === "ping" || state.phase === "down" || state.phase === "up";
  return <section className="my-panel">
    <h2 className="my-h2">Speed test</h2>
    <div className="my-speed">
      <div><span className="my-label">Response</span><strong>{state.pingMs !== undefined ? `${state.pingMs} ms` : "—"}</strong></div>
      <div><span className="my-label">Download</span><strong>{state.downBps ? mbps(state.downBps) : state.phase === "down" ? "testing…" : "—"}</strong></div>
      <div><span className="my-label">Upload</span><strong>{state.upBps ? mbps(state.upBps) : state.phase === "up" ? "testing…" : "—"}</strong></div>
    </div>
    <button type="button" className="primary-button" onClick={() => void run()} disabled={busy}>{busy ? "Testing…" : state.phase === "done" ? "Test again" : "Start speed test"}</button>
    {state.phase === "error" && <p className="form-error" role="alert">{state.error}</p>}
    <p className="my-sub">Measures between your device and our server. Wi-Fi, other devices using the connection and your device itself all affect the result; for the truest figure, test on a computer connected by cable with other devices idle.{planDownBps ? ` Your plan: ${mbps(planDownBps)} down / ${mbps(planUpBps)} up.` : ""}</p>
  </section>;
}

/** Change plan: choose, see what it costs and when it starts, confirm. */
export function PlanChanger({ orgId, subscriptionId, currentPlanId, plans }: { orgId: string; subscriptionId: string; currentPlanId: string; plans: Array<{ id: string; name: string; downloadKbps: number; uploadKbps: number; monthlyKobo: number }> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [planId, setPlanId] = useState("");
  const [quote, setQuote] = useState<{ text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const pick = async (id: string) => {
    setPlanId(id); setQuote(null); setError("");
    if (!id) return;
    try { setQuote(await post<{ text: string }>(`/api/my/${orgId}/plan`, { subscriptionId, planId: id }, "PUT")); } catch (e) { setError(e instanceof Error ? e.message : "Unable to check this change."); }
  };
  const confirm = async () => {
    setBusy(true); setError("");
    try { const r = await post<{ text: string }>(`/api/my/${orgId}/plan`, { subscriptionId, planId }); setDone(r.text); setOpen(false); router.refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to change the plan."); } finally { setBusy(false); }
  };
  if (!open) return <p className="my-sub">{done && <span className="my-in">{done} </span>}<button type="button" className="text-action" onClick={() => setOpen(true)}>Change plan</button></p>;
  return <div className="my-plan">
    <div className="my-plan-list">{plans.map((p) => <button key={p.id} type="button" className={`my-plan-option ${planId === p.id ? "active" : ""} ${p.id === currentPlanId ? "current" : ""}`} onClick={() => void pick(p.id)} aria-pressed={planId === p.id}>
      <strong>{p.name}</strong><span>{p.downloadKbps >= 1000 ? `${p.downloadKbps / 1000} Mb/s` : `${p.downloadKbps} kb/s`}</span><span>₦{(p.monthlyKobo / 100).toLocaleString("en-NG")}/month</span>{p.id === currentPlanId && <small>your plan</small>}</button>)}</div>
    {quote && <p className="my-note">{quote.text}</p>}
    {error && <p className="form-error" role="alert">{error}{error.includes("Pay ") ? <> <Link href="?tab=payments">Pay now</Link></> : null}</p>}
    <p><button type="button" className="primary-button" disabled={!quote || busy} onClick={() => void confirm()}>{busy ? "Changing…" : "Confirm change"}</button> <button type="button" className="text-action" onClick={() => { setOpen(false); setPlanId(""); setQuote(null); setError(""); }}>Cancel</button></p>
  </div>;
}

/** Support requests: list, open one, read and reply. */
type Ticket = { id: string; category: string; subject: string; status: string; createdAt: string; updatedAt: string; unread: boolean };
type Thread = { id: string; subject: string; status: string; messages: Array<{ id: string; author: string; body: string; createdAt: string; by: string | null }> };
const CATEGORY_TEXT: Record<string, string> = { CONNECTION: "No internet / connection drops", SLOW: "Slow speed", BILLING: "Billing or payment", PASSWORD: "Password change (Wi-Fi or PPPoE)", PLAN: "Plan or service change", PHONE_CHANGE: "Change my phone number", RELOCATION: "Move my connection to a new address", OTHER: "Something else" };
const SUBJECT_FOR: Record<string, string> = { PASSWORD: "Please change my password", PHONE_CHANGE: "Please change my phone number", RELOCATION: "Please move my connection" };
const TICKET_STATUS: Record<string, string> = { OPEN: "Open", IN_PROGRESS: "Being worked on", WAITING_CUSTOMER: "Waiting for your reply", RESOLVED: "Resolved", CLOSED: "Closed" };

export function SupportTickets({ orgId, services, preview, prefill, start }: { orgId: string; services: Array<{ id: string; label: string }>; preview: boolean; prefill?: { subject: string; body: string } | null; start?: string | null }) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  // Arriving from the connection check's "Report this": a request about the connection, already filled in.
  const [form, setForm] = useState<{ category: string; subject: string; body: string; subscriptionId: string; phone?: string; address?: string; preferredDate?: string } | null>(prefill && !preview ? { category: "CONNECTION", subject: prefill.subject, body: prefill.body, subscriptionId: services[0]?.id ?? "" }
    // Arriving from "Change phone number" or "Move my connection": that request, ready to fill in.
    : start && CATEGORY_TEXT[start] && !preview ? { category: start, subject: SUBJECT_FOR[start] ?? "", body: "", subscriptionId: services[0]?.id ?? "" } : null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => fetch(`/api/my/${orgId}/tickets`, { credentials: "include", cache: "no-store" }).then((r) => r.json()).then(setTickets).catch(() => setTickets([])), [orgId]);
  useEffect(() => { void load(); }, [load]);
  const open = async (id: string) => { setError(""); try { const r = await fetch(`/api/my/${orgId}/tickets/${id}`, { credentials: "include", cache: "no-store" }); setThread(await r.json()); void load(); } catch { setError("Unable to open the request."); } };
  const create = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return; setBusy(true); setError("");
    try {
      const extra = form.category === "PHONE_CHANGE" ? { phone: form.phone ?? "" } : form.category === "RELOCATION" ? { address: form.address ?? "", ...(form.preferredDate ? { preferredDate: form.preferredDate } : {}) } : {};
      const r = await post<{ id: string }>(`/api/my/${orgId}/tickets`, { category: form.category, subject: form.subject, body: form.body, subscriptionId: form.subscriptionId || null, ...extra }); setForm(null); await load(); await open(r.id);
    }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to send."); } finally { setBusy(false); }
  };
  const send = async (e: FormEvent) => {
    e.preventDefault(); if (!thread || !reply.trim()) return; setBusy(true); setError("");
    try { await post(`/api/my/${orgId}/tickets/${thread.id}`, { body: reply.trim() }); setReply(""); await open(thread.id); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to send."); } finally { setBusy(false); }
  };
  if (thread) return <section className="my-panel">
    <p><button type="button" className="text-action" onClick={() => { setThread(null); void load(); }}>← All requests</button></p>
    <h2 className="my-h2">#{thread.id} · {thread.subject}</h2>
    <p className="my-sub">{TICKET_STATUS[thread.status] ?? thread.status}</p>
    <ol className="my-thread">{thread.messages.map((m) => <li key={m.id} className={m.author === "CUSTOMER" ? "mine" : "theirs"}><span className="my-sub">{m.author === "CUSTOMER" ? "You" : m.by ?? "Support"} · {new Date(m.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" })}</span><p>{m.body}</p></li>)}</ol>
    {thread.status !== "CLOSED" && !preview && <form className="my-form" onSubmit={(e) => void send(e)}><textarea className="text-input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply" maxLength={4000} /><button type="submit" className="primary-button" disabled={busy || !reply.trim()}>{busy ? "Sending…" : "Send reply"}</button></form>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>;
  return <section className="my-panel">
    <h2 className="my-h2">Support</h2>
    {!form && !preview && <p><button type="button" className="primary-button" onClick={() => setForm({ category: "CONNECTION", subject: "", body: "", subscriptionId: services[0]?.id ?? "" })}>New request</button></p>}
    {form && <form className="my-form" onSubmit={(e) => void create(e)}>
      <label><span className="my-label">What is it about?</span><select className="select-input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value, subject: form.subject || (SUBJECT_FOR[e.target.value] ?? "") })}>{Object.entries(CATEGORY_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      {form.category === "PHONE_CHANGE" && <label><span className="my-label">New phone number</span><input className="text-input" type="tel" required maxLength={30} value={form.phone ?? ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="0803 123 4567" /><span className="my-sub">Sign-in codes go to this number once our staff have made the change.</span></label>}
      {form.category === "RELOCATION" && <>
        <label><span className="my-label">New address</span><textarea className="text-input" rows={2} required maxLength={300} value={form.address ?? ""} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="House number, street, area, landmark" /></label>
        <label><span className="my-label">When would you like to move? (optional)</span><input className="text-input" type="date" value={form.preferredDate ?? ""} onChange={(e) => setForm({ ...form, preferredDate: e.target.value })} /></label>
      </>}
      {services.length > 1 && <label><span className="my-label">Which service?</span><select className="select-input" value={form.subscriptionId} onChange={(e) => setForm({ ...form, subscriptionId: e.target.value })}>{services.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>}
      <label><span className="my-label">Title</span><input className="text-input" required maxLength={120} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></label>
      <label><span className="my-label">Details</span><textarea className="text-input" rows={4} required maxLength={4000} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder={form.category === "PASSWORD" ? "Which password (Wi-Fi name or your internet login), and the new one you would like — or ask us to choose one." : "When did it start? Which lights are on your router? Anything you have tried?"} /></label>
      <p><button type="submit" className="primary-button" disabled={busy}>{busy ? "Sending…" : "Send request"}</button> <button type="button" className="text-action" onClick={() => setForm(null)}>Cancel</button></p>
    </form>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {!tickets ? <p className="my-sub">Loading…</p> : !tickets.length ? <p className="my-sub">No requests yet.</p>
      : <ul className="my-tickets">{tickets.map((t) => <li key={t.id}><button type="button" onClick={() => void open(t.id)}><strong>#{t.id} · {t.subject}</strong><span className="my-sub">{CATEGORY_TEXT[t.category] ?? t.category} · {TICKET_STATUS[t.status] ?? t.status}{t.unread ? " · new reply" : ""}</span></button></li>)}</ul>}
  </section>;
}

type CheckView = { state: string; tone: "ok" | "warn" | "bad"; title: string; advice: string[]; report: boolean; since: string | null; lightDbm: number | null; checkedAt: string | null };

/** "Is my internet down?" — the connection check at the top of the customer page (docs/p9-billing.md §24). */
export function ConnectionCheck({ orgId, initial, preview }: { orgId: string; initial: CheckView; preview: boolean }) {
  const [c, setC] = useState(initial);
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    try { const r = await fetch(`/api/my/${orgId}/status`, { credentials: "include", cache: "no-store" }); if (r.ok) setC(await r.json() as CheckView); } finally { setBusy(false); }
  };
  const ago = (iso: string | null) => { if (!iso) return null; const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000); return m < 2 ? "just now" : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  return <section className={`my-check-card ${c.tone}`} aria-live="polite">
    <div className="my-check-head"><strong>{c.tone === "ok" ? "✅" : c.tone === "warn" ? "⚠️" : "🔴"} {c.title}</strong>
      <button type="button" className="text-action" onClick={() => void again()} disabled={busy}>{busy ? "Checking…" : "Check again"}</button></div>
    <ul>{c.advice.map((a, i) => <li key={i}>{a}</li>)}</ul>
    <p className="my-sub">{[c.since ? `Since ${new Date(c.since).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : null, c.lightDbm !== null ? `Fibre signal ${c.lightDbm.toFixed(1)} dBm` : null, c.checkedAt ? `checked ${ago(c.checkedAt)}` : null].filter(Boolean).join(" · ")}</p>
    {c.report && !preview && <p><a className="primary-button" href="?tab=support&report=1">Report this</a></p>}
  </section>;
}


/** How often the customer pays (T9): monthly, 3 or 12 months, from the next renewal. */
export function TermChooser({ orgId, subscriptionId, current, terms, preview }: { orgId: string; subscriptionId: string; current: number; terms: Array<{ months: number; amountKobo: number; termDiscount: number }>; preview: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const naira = (k: number) => `₦${(k / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
  const choose = async (months: number) => {
    if (months === current || preview) return;
    setBusy(true); setError("");
    try { await post(`/api/my/${orgId}/term`, { subscriptionId, termMonths: months }); router.refresh(); } catch (e) { setError(e instanceof Error ? e.message : "Unable to change."); } finally { setBusy(false); }
  };
  return <div className="my-terms" role="radiogroup" aria-label="How often you pay">
    {terms.map((t) => <button key={t.months} type="button" role="radio" aria-checked={t.months === current} className={`my-term ${t.months === current ? "active" : ""}`} disabled={busy || preview} onClick={() => void choose(t.months)}>
      <strong>{t.months === 1 ? "Monthly" : `${t.months} months`}</strong><span>{naira(t.amountKobo)}</span>{t.termDiscount > 0 && <span className="my-in">save {t.termDiscount} %</span>}
    </button>)}
    <span className="my-sub">A change applies from your next renewal; nothing is charged now.</span>
    {error && <span className="form-error" role="alert">{error}</span>}
  </div>;
}
