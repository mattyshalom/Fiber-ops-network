"use client";

import { useState, type FormEvent } from "react";
import { CheckCircle2, LoaderCircle, LocateFixed, MapPin } from "lucide-react";

type Plan = { id: string; name: string; downloadKbps: number; uploadKbps: number; priceKobo: number };
type Coverage = { covered: boolean | null; meters: number | null } | null;

const speed = (kbps: number) => (kbps >= 1000 ? `${+(kbps / 1000).toFixed(kbps % 1000 ? 1 : 0)} Mb/s` : `${kbps} kb/s`);
const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;

/** The sign-up form: contact, address, location (with a coverage check), plan, consent. */
export function JoinForm({ orgId, plans }: { orgId: string; plans: Plan[] }) {
  const [form, setForm] = useState({ name: "", phone: "", email: "", address: "", planId: plans[0]?.id ?? "", message: "", whatsappOptIn: false, website: "" });
  const [point, setPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  const [coverage, setCoverage] = useState<Coverage>(null);
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ id: string; duplicate: boolean; covered: boolean | null } | null>(null);

  const locate = () => {
    setError("");
    if (!("geolocation" in navigator)) { setError("Your browser cannot share its location. Type the address instead."); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const p = { latitude: +pos.coords.latitude.toFixed(6), longitude: +pos.coords.longitude.toFixed(6) };
      setPoint(p);
      try {
        const r = await fetch(`/api/join/${orgId}?lat=${p.latitude}&lng=${p.longitude}`);
        if (r.ok) setCoverage(await r.json() as Coverage);
      } finally { setLocating(false); }
    }, () => { setLocating(false); setError("We could not get your location. Allow location access, or just type the address."); }, { enableHighAccuracy: true, timeout: 15_000 });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await fetch(`/api/join/${orgId}`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, planId: form.planId || null, ...(point ?? {}) }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { error?: string }).error ?? "Something went wrong. Please try again.");
      setDone(d as { id: string; duplicate: boolean; covered: boolean | null });
    } catch (err) { setError(err instanceof Error ? err.message : "Something went wrong."); } finally { setBusy(false); }
  };

  if (done) return <div className="join-done" role="status">
    <CheckCircle2 size={28} aria-hidden />
    <h2>{done.duplicate ? "We already have your request" : "Thank you, we have your request"}</h2>
    <p>Your request number is <strong>#{done.id}</strong>. {done.duplicate ? "Our team is already working on it and will call you." : "Our team will call you to arrange a site visit."}</p>
    {done.covered === false && <p className="my-sub">Your location looks a little outside our current network. We will still check, and tell you honestly whether we can connect you.</p>}
  </div>;

  return <form className="my-form join-form" onSubmit={(e) => void submit(e)}>
    <label><span className="my-label">Your name</span><input id="join-name" className="text-input" autoComplete="name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
    <label><span className="my-label">Phone number</span><input id="join-phone" className="text-input" type="tel" autoComplete="tel" required placeholder="0803 123 4567" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
    <label><span className="my-label">E-mail (optional)</span><input id="join-email" className="text-input" type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
    <label><span className="my-label">Address for the connection</span><textarea id="join-address" className="text-input" rows={2} required autoComplete="street-address" placeholder="House number, street, area, landmark" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
    <div className="join-locate">
      <button type="button" className="soft-button" onClick={locate} disabled={locating}>{locating ? <LoaderCircle size={14} className="spin" aria-hidden /> : <LocateFixed size={14} aria-hidden />} {point ? "Update my location" : "I am at the address: use my location"}</button>
      {point && <span className="my-sub"><MapPin size={12} aria-hidden /> Location added</span>}
      {coverage && coverage.covered === null && <p className="my-sub">Thank you: we will check your address and tell you whether we can connect you.</p>}
      {coverage && coverage.covered !== null && <p className={coverage.covered ? "join-covered yes" : "join-covered no"}>{coverage.covered ? `Good news: our fibre is about ${coverage.meters} m from you.` : "This location looks outside our current network. Send the request anyway and we will check."}</p>}
    </div>
    {plans.length > 0 && <fieldset className="join-plans"><legend className="my-label">Plan you are interested in</legend>
      {plans.map((p) => <label key={p.id} className={form.planId === p.id ? "join-plan active" : "join-plan"}>
        <input type="radio" name="plan" value={p.id} checked={form.planId === p.id} onChange={() => setForm({ ...form, planId: p.id })} />
        <span><strong>{p.name}</strong> {speed(p.downloadKbps)}{p.uploadKbps === p.downloadKbps ? " both ways" : ` / ${speed(p.uploadKbps)} up`}</span><span className="join-price">{naira(p.priceKobo)}/month</span>
      </label>)}
    </fieldset>}
    <label><span className="my-label">Anything we should know? (optional)</span><textarea id="join-message" className="text-input" rows={2} placeholder="Best time to call, building type, number of floors…" value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></label>
    <p className="my-sub join-privacy">We use these details to check coverage, contact you and set up your service, as explained in our <a href={`/privacy/${orgId}`} target="_blank" rel="noopener noreferrer">privacy notice</a>.</p>
    <label className="join-consent"><input id="join-whatsapp" type="checkbox" checked={form.whatsappOptIn} onChange={(e) => setForm({ ...form, whatsappOptIn: e.target.checked })} /> You may send me service messages on WhatsApp (bills, receipts, outages).</label>
    {/* A field people never see; bots fill it in. */}
    <label className="join-hp" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} /></label>
    {error && <div className="form-error" role="alert">{error}</div>}
    <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={14} className="spin" aria-hidden /> : null} Send my request</button>
    <p className="my-sub">We use your details only to arrange your connection.</p>
  </form>;
}
