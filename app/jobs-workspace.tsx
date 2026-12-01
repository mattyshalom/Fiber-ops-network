"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { AlertTriangle, Camera, CheckCircle2, ChevronLeft, CloudOff, LoaderCircle, MapPin, Navigation, Phone, Plus, RefreshCw, Trash2, Truck, Wrench, X } from "lucide-react";
import { TimeSheets } from "@/app/jobs-timesheets";
import { pendingView, type QueuedAction } from "@/lib/jobs/field-queue";
import { claimFor, discard, onQueueChange, outbox, readSaved, retry, save, sendWaiting, submit as queueAction, syncState } from "@/lib/jobs/field-store";

/**
 * Technician jobs (docs/p13-operations-platform-plan.md T10), made for a phone: the list of my
 * jobs (or all, for dispatchers), and a job page to call the customer, open the map, say "on my
 * way" / "on site", take photos, take materials from the van, record the ONU swap, get the
 * customer's signature, and finish.
 *
 * Works with no signal (2026-12-01): the technician's jobs and job pages are saved on the phone, and
 * what they do (on my way, on site, photos, finishing) waits on the phone and is sent, in order,
 * when the signal is back (lib/jobs/field-store.ts). Dispatching stays online-only.
 */

type Kind = "INCIDENT" | "SURVEY" | "INSTALL" | "ONU_REPLACEMENT" | "MAINTENANCE";
type Status = "OPEN" | "ASSIGNED" | "EN_ROUTE" | "ON_SITE" | "DONE" | "CANCELLED";
type Job = {
  id: string; kind: Kind; status: Status; title: string; details: string | null; scheduledAt: string | null; address: string | null; latitude: number | null; longitude: number | null;
  startedAt: string | null; arrivedAt: string | null; doneAt: string | null; outcome: string | null; signedByName: string | null; signedAt: string | null; oldSerial: string | null; newSerial: string | null;
  assignedTo: { id: string; displayName: string } | null; customer: { id: string; accountRef: string; name: string; phone: string | null; address: string | null } | null;
  incident: { id: string; title: string; status: string; severity: string } | null; serviceRequest: { id: string; stage: string; name: string; phone: string; plan: { name: string } | null } | null;
  ont: { id: string; serial: string | null; ontId: number; status: string; rxDbm: number | null; device: { id: string; name: string } } | null;
  _count: { photos: number; materials: number };
};
type Stock = { itemId: string; sku: string; name: string; unit: string; serialized: boolean; available: number; serials: string[] };
type Detail = Job & { hasSignature: boolean; photos: Array<{ id: string; url: string; caption: string | null }>; materials: Array<{ id: string; type: string; quantity: string; serialNumber: string | null; item: { name: string; unit: string } }>; van: { id: string; code: string; name: string; stock: Stock[] } | null };
type List = { me: { id: string; canDispatch: boolean; van: { id: string; name: string } | null }; technicians: Array<{ id: string; displayName: string }>; jobs: Job[] };

const KIND: Record<Kind, string> = { INCIDENT: "Fault", SURVEY: "Survey", INSTALL: "Installation", ONU_REPLACEMENT: "ONU replacement", MAINTENANCE: "Maintenance" };
const STATUS: Record<Status, { label: string; tone: string }> = {
  OPEN: { label: "Not assigned", tone: "tone-warn" }, ASSIGNED: { label: "Assigned", tone: "tone-none" }, EN_ROUTE: { label: "On the way", tone: "tone-warn" },
  ON_SITE: { label: "On site", tone: "tone-ok" }, DONE: { label: "Done", tone: "tone-ok" }, CANCELLED: { label: "Cancelled", tone: "tone-none" },
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null);
const mapLink = (j: Pick<Job, "latitude" | "longitude" | "address">) => (j.latitude !== null && j.longitude !== null ? `https://www.google.com/maps/dir/?api=1&destination=${j.latitude},${j.longitude}` : j.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.address)}` : null);

/** No signal (or the server is out of reach): the screens fall back to what is saved on the phone. */
class NoSignal extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response;
  try { r = await fetch(path, { credentials: "include", ...init, headers: init?.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...(init?.headers ?? {}) } }); }
  catch { throw new NoSignal("No signal. Try again when you are back online."); }
  if (r.status === 502 || r.status === 503 || r.status === 504) throw new NoSignal("FiberOps cannot be reached right now. Try again in a moment.");
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

/** Shrink a big photo before upload (phones take 4–12 MB pictures; 2000 px is plenty as evidence). */
async function shrink(file: File): Promise<Blob> {
  if (file.size < 1_200_000 || !/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? file), "image/jpeg", 0.85));
}

/** The map of jobs, loaded only when someone opens it (not part of the offline phone page). */
const JobsMap = dynamic(() => import("@/app/jobs-map"), { ssr: false, loading: () => <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading the map…</div> });

type Field = { queue: QueuedAction[]; signedOut: boolean; userId: string | null; sendNow: () => void };

/** The phone's queue of unsent actions, sent every 30 seconds, when the phone says it is online again, and on demand. */
function useField(userId: string | null): Field {
  const [queue, setQueue] = useState<QueuedAction[]>([]);
  const [signedOut, setSignedOut] = useState(false);
  const refresh = useCallback(async () => { setQueue(await outbox()); setSignedOut(syncState.signedOut); }, []);
  const sendNow = useCallback(() => { if (userId) void sendWaiting(userId).then(refresh); }, [userId, refresh]);
  useEffect(() => {
    void refresh();
    const off = onQueueChange(() => void refresh());
    window.addEventListener("online", sendNow);
    const t = window.setInterval(sendNow, 30_000);
    sendNow();
    return () => { off(); window.removeEventListener("online", sendNow); window.clearInterval(t); };
  }, [refresh, sendNow]);
  return { queue, signedOut, userId, sendNow };
}

function FieldBanner({ field, savedAt }: { field: Field; savedAt: string | null }) {
  const unsent = field.queue.filter((a) => a.state === "waiting").length;
  const failed = field.queue.filter((a) => a.state === "failed").length;
  if (!savedAt && !unsent && !failed && !field.signedOut) return null;
  return <div className="jobs-offline" role="status">
    {savedAt && <p><CloudOff size={14} aria-hidden /> <span><strong>No signal.</strong> Showing what was saved on this phone {when(savedAt)}.</span></p>}
    {unsent > 0 && <p><RefreshCw size={14} aria-hidden /> <span>{unsent} change{unsent === 1 ? "" : "s"} waiting to be sent{field.signedOut ? "" : "; sent by themselves when there is signal while FiberOps is open"}.</span>
      {!field.signedOut && <button type="button" className="text-action" onClick={field.sendNow}>Send now</button>}</p>}
    {field.signedOut && <p><AlertTriangle size={14} aria-hidden /> <span>Your sign-in has ended. <Link href="/field">Sign in again</Link> as yourself to send them; signing in as someone else deletes them.</span></p>}
    {failed > 0 && <p><AlertTriangle size={14} aria-hidden /> <span>{failed} change{failed === 1 ? " was" : "s were"} refused. Open the job to see why.</span></p>}
  </div>;
}

let lastPrefetch = 0;
/** Save every job of mine on the phone, so it opens with no signal (at most every 5 minutes). */
async function prefetch(list: List) {
  if (Date.now() - lastPrefetch < 5 * 60_000) return;
  lastPrefetch = Date.now();
  for (const j of list.jobs.filter((x) => x.assignedTo?.id === list.me.id)) {
    try { await save(`job:${j.id}`, await call<Detail>(`/api/jobs/${j.id}`)); } catch (e) { if (e instanceof NoSignal) { lastPrefetch = 0; return; } }
  }
}

export function JobsWorkspace() {
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [state, setState] = useState<"open" | "closed">("open");
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [view, setView] = useState<"list" | "map">("list");
  const [times, setTimes] = useState(false);
  const load = useCallback(async () => {
    // Only my own lists are kept on the phone (a dispatcher's "everyone's" list is not).
    const key = scope === "mine" ? `list:${state}` : null;
    try {
      const list = await call<List>(`/api/jobs?scope=${scope}&state=${state}`);
      await claimFor(list.me.id);
      setData(list); setSavedAt(null); setError("");
      if (key) await save(key, list);
      if (state === "open") void prefetch(list);
    } catch (e) {
      const saved = e instanceof NoSignal && key ? await readSaved<List>(key) : null;
      if (saved) { setData(saved.value); setSavedAt(saved.savedAt); setError(""); return; }
      setError(e instanceof NoSignal ? `${e.message} ${key ? "This list has not been saved on this phone yet." : "Everyone's jobs are not kept on the phone; choose Mine."}` : e instanceof Error ? e.message : "Unable to load jobs.");
    }
  }, [scope, state]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]);
  // A link from a Telegram / e-mail job message: /field?job=123 opens that job.
  useEffect(() => {
    const job = new URLSearchParams(window.location.search).get("job");
    if (job && /^\d{1,18}$/.test(job)) setOpenId(job);
  }, []);
  const field = useField(data?.me.id ?? null);
  // Something just got sent: read the list again.
  const sentAt = useRef(0);
  useEffect(() => { if (syncState.lastSent > sentAt.current) { sentAt.current = syncState.lastSent; void load(); } }, [field.queue, load]);
  const jobs = useMemo(() => (data?.jobs ?? []).map((j) => pendingView(j, field.queue)), [data, field.queue]);

  if (openId) return <JobPage id={openId} me={data?.me ?? null} technicians={data?.technicians ?? []} field={field} onBack={() => { setOpenId(null); void load(); }} />;
  return <section className="jobs" aria-label="Field jobs">
    <div className="section-heading"><div><span className="eyebrow">FIELD WORK</span><h1>{scope === "mine" ? "My jobs" : "All jobs"}</h1>
      <p>{data?.me.van ? <><Truck size={13} aria-hidden /> Materials come from {data.me.van.name}.</> : "Faults, surveys, installations, ONU replacements and maintenance visits."}</p></div>
      {data?.me.canDispatch && <button type="button" className="primary-button" onClick={() => setCreating(true)}><Plus size={14} /> New job</button>}
    </div>
    <div className="nms-tabs" role="tablist">
      {data?.me.canDispatch && <><button type="button" role="tab" aria-selected={scope === "mine"} className={`nms-chip ${scope === "mine" ? "active" : ""}`} onClick={() => setScope("mine")}>Mine</button>
        <button type="button" role="tab" aria-selected={scope === "all"} className={`nms-chip ${scope === "all" ? "active" : ""}`} onClick={() => setScope("all")}>Everyone&apos;s</button><span className="jobs-sep" /></>}
      <button type="button" className={`nms-chip ${!times && state === "open" ? "active" : ""}`} onClick={() => { setTimes(false); setState("open"); }}>To do</button>
      <button type="button" className={`nms-chip ${!times && state === "closed" ? "active" : ""}`} onClick={() => { setTimes(false); setState("closed"); }}>Done (60 days)</button>
      <button type="button" className={`nms-chip ${times ? "active" : ""}`} aria-pressed={times} onClick={() => setTimes(true)}>Time sheets</button>
      {!times && state === "open" && <><span className="jobs-sep" />
        <button type="button" className={`nms-chip ${view === "list" ? "active" : ""}`} aria-pressed={view === "list"} onClick={() => setView("list")}>List</button>
        <button type="button" className={`nms-chip ${view === "map" ? "active" : ""}`} aria-pressed={view === "map"} onClick={() => setView("map")}><MapPin size={12} aria-hidden /> Map</button></>}
    </div>
    <FieldBanner field={field} savedAt={savedAt} />
    {error && <div className="form-error">{error}</div>}
    {creating && data && <NewJob technicians={data.technicians} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setOpenId(id); }} />}
    {times ? <TimeSheets technicians={data?.technicians ?? []} onOpen={setOpenId} />
      : !data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>
      : state === "open" && view === "map" ? (savedAt ? <div className="ops-empty">The map needs signal. The list works without it.</div>
        : <JobsMap jobs={jobs} onOpen={setOpenId} showTechnician={scope === "all"} />)
      : !jobs.length ? <div className="ops-empty">{state === "open" ? "Nothing to do right now." : "No finished jobs in the last 60 days."}</div>
      : <ul className="jobs-list">{jobs.map((j) => <li key={j.id}><button type="button" className="jobs-card" onClick={() => setOpenId(j.id)}>
        <span className="jobs-card-top"><span className="nms-chip">{KIND[j.kind]}</span><span className={`bill-status ${STATUS[j.status as Status].tone}`}>{STATUS[j.status as Status].label}</span><small>#{j.id}</small>
          {j.unsent > 0 && <span className="jobs-unsent"><RefreshCw size={11} aria-hidden /> not sent yet</span>}{j.failed > 0 && <span className="jobs-unsent bad"><AlertTriangle size={11} aria-hidden /> refused</span>}</span>
        <strong>{j.title}</strong>
        <small className="nms-sub">{[when(j.scheduledAt), j.address, scope === "all" ? j.assignedTo?.displayName ?? "nobody" : null].filter(Boolean).join(" · ") || "No time or place set"}</small>
      </button></li>)}</ul>}
  </section>;
}

function NewJob({ technicians, onClose, onCreated }: { technicians: List["technicians"]; onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ kind: "INCIDENT" as "INCIDENT" | "ONU_REPLACEMENT" | "MAINTENANCE", ref: "", title: "", details: "", assignedToId: "", scheduledAt: "", address: "" });
  const [options, setOptions] = useState<Array<{ id: string; label: string }>>([]);
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (f.kind === "MAINTENANCE" && q.trim().length < 2) { setOptions([]); return; }
    const t = setTimeout(() => {
      void call<Array<{ id: string; label: string }>>(`/api/jobs/options?for=${f.kind === "INCIDENT" ? "incident" : "customer"}&q=${encodeURIComponent(q)}`).then(setOptions).catch(() => setOptions([]));
    }, 250);
    return () => clearTimeout(t);
  }, [f.kind, q]);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await call<{ id: string }>("/api/jobs", { method: "POST", body: JSON.stringify({ kind: f.kind, ...(f.title.trim() ? { title: f.title.trim() } : {}), details: f.details.trim() || null, assignedToId: f.assignedToId || null,
        scheduledAt: f.scheduledAt ? new Date(f.scheduledAt).toISOString() : null, address: f.address.trim() || null,
        ...(f.kind === "INCIDENT" ? { incidentId: f.ref } : f.kind === "ONU_REPLACEMENT" ? { customerId: f.ref } : f.ref ? { customerId: f.ref } : {}) }) });
      onCreated(r.id);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to create."); } finally { setBusy(false); }
  };
  return <form className="panel jobs-form" onSubmit={(e) => void submit(e)}>
    <div className="ops-panel-heading"><div><span className="eyebrow">NEW JOB</span><h2>Send a technician</h2></div><button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button></div>
    <label><span className="field-label">What</span><select className="select-input" value={f.kind} onChange={(e) => { setF({ ...f, kind: e.target.value as typeof f.kind, ref: "" }); setQ(""); }}>
      <option value="INCIDENT">Fault (an incident)</option><option value="ONU_REPLACEMENT">ONU replacement</option><option value="MAINTENANCE">Maintenance / other</option></select></label>
    <label><span className="field-label">{f.kind === "INCIDENT" ? "Find the incident" : f.kind === "ONU_REPLACEMENT" ? "Find the customer" : "Customer (optional)"}</span>
      <input className="text-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={f.kind === "INCIDENT" ? "Title (or leave empty for the latest)" : "Account number, name or phone"} /></label>
    <label><span className="field-label">{f.kind === "INCIDENT" ? "Incident" : "Customer"}</span>
      <select className="select-input" required={f.kind !== "MAINTENANCE"} value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })}><option value="">{options.length ? "Choose…" : f.kind === "INCIDENT" ? "No open incident found" : "Type to search"}</option>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
    <label><span className="field-label">Title {f.kind === "MAINTENANCE" ? "" : "(optional)"}</span><input className="text-input" required={f.kind === "MAINTENANCE"} maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={f.kind === "MAINTENANCE" ? "e.g. Clean PoP rack, check UPS" : "Filled in from the incident / customer"} /></label>
    <label><span className="field-label">Technician</span><select className="select-input" value={f.assignedToId} onChange={(e) => setF({ ...f, assignedToId: e.target.value })}><option value="">Nobody yet</option>{technicians.map((t) => <option key={t.id} value={t.id}>{t.displayName}</option>)}</select></label>
    <label><span className="field-label">When</span><input className="text-input" type="datetime-local" value={f.scheduledAt} onChange={(e) => setF({ ...f, scheduledAt: e.target.value })} /></label>
    <label className="jobs-wide"><span className="field-label">Address (optional)</span><input className="text-input" maxLength={300} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
    <label className="jobs-wide"><span className="field-label">Notes for the technician</span><textarea className="text-input" rows={3} maxLength={4000} value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} /></label>
    {error && <div className="form-error jobs-wide">{error}</div>}
    <div className="form-actions jobs-wide"><button type="button" className="soft-button" onClick={onClose}>Cancel</button><button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" /> : null} Create job</button></div>
  </form>;
}

function JobPage({ id, me, technicians, field, onBack }: { id: string; me: List["me"] | null; technicians: List["technicians"]; field: Field; onBack: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [finishing, setFinishing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    try { const job = await call<Detail>(`/api/jobs/${id}`); setD(job); setSavedAt(null); setError(""); if (job.assignedTo?.id === me?.id) await save(`job:${id}`, job); }
    catch (e) {
      const saved = e instanceof NoSignal ? await readSaved<Detail>(`job:${id}`) : null;
      if (saved) { setD(saved.value); setSavedAt(saved.savedAt); setError(""); return; }
      setError(e instanceof NoSignal ? `${e.message} This job has not been saved on this phone yet: open it once while you have signal.` : e instanceof Error ? e.message : "Unable to load the job.");
    }
  }, [id, me?.id]);
  useEffect(() => { void load(); }, [load]);
  // Read the job again once something of it got sent.
  const sentAt = useRef(syncState.lastSent);
  useEffect(() => { if (syncState.lastSent > sentAt.current) { sentAt.current = syncState.lastSent; void load(); } }, [field.queue, load]);
  const mineQueued = useMemo(() => field.queue.filter((a) => a.jobId === id), [field.queue, id]);
  const pendingPhotos = useMemo(() => mineQueued.flatMap((a) => (a.kind === "PHOTO" ? [{ id: a.id, url: URL.createObjectURL(a.photo), failed: a.state === "failed" }] : [])), [mineQueued]);
  useEffect(() => () => pendingPhotos.forEach((p) => URL.revokeObjectURL(p.url)), [pendingPhotos]);
  /** Through the phone's queue: sent now when there is signal, else kept and sent later. */
  const act = async (label: string, run: (userId: string) => Promise<{ state: "sent" | "waiting" }>) => {
    if (!me) return;
    setBusy(label); setError("");
    try { const r = await run(me.id); if (r.state === "sent") await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "That did not work."); } finally { setBusy(""); }
  };
  const move = (status: "EN_ROUTE" | "ON_SITE") => act(status, (userId) => queueAction({ kind: "MOVE", jobId: id, status }, userId));
  const dispatch = async (body: Record<string, unknown>) => { setBusy("dispatch"); setError(""); try { await call(`/api/jobs/${id}`, { method: "PATCH", body: JSON.stringify(body) }); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That did not work."); } finally { setBusy(""); } };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = Array.from(files);
    await act("photo", async (userId) => {
      let sent = false;
      for (const file of list) {
        const r = await queueAction({ kind: "PHOTO", jobId: id, photo: await shrink(file), name: file.name.replace(/\.\w+$/, "") + ".jpg" }, userId);
        sent ||= r.state === "sent";
      }
      return { state: sent ? "sent" : "waiting" };
    });
    if (fileRef.current) fileRef.current.value = "";
  };
  if (!d) return <section className="jobs"><FieldBanner field={field} savedAt={null} />{error ? <div className="form-error">{error}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>}</section>;
  const v = pendingView(d, field.queue);
  const mine = d.assignedTo?.id === me?.id;
  const open = v.status !== "DONE" && v.status !== "CANCELLED";
  const failed = mineQueued.filter((a) => a.state === "failed");
  const finishedHere = d.status !== "DONE" && v.status === "DONE";
  const phone = d.customer?.phone ?? d.serviceRequest?.phone ?? null;
  const map = mapLink(d);

  return <section className="jobs jobs-page" aria-label={`Job ${d.id}`}>
    <p><button type="button" className="text-action" onClick={onBack}><ChevronLeft size={14} /> All jobs</button></p>
    <FieldBanner field={field} savedAt={savedAt} />
    <div className="jobs-head"><span className="nms-chip">{KIND[d.kind]}</span><span className={`bill-status ${STATUS[v.status as Status].tone}`}>{STATUS[v.status as Status].label}</span><small>#{d.id}</small>{v.unsent > 0 && <span className="jobs-unsent"><RefreshCw size={11} aria-hidden /> not sent yet</span>}</div>
    <h1 className="jobs-title">{d.title}</h1>
    <div className="jobs-quick">
      {phone && <a className="soft-button" href={`tel:${phone.replace(/\s+/g, "")}`}><Phone size={14} /> Call {d.customer?.name ?? d.serviceRequest?.name}</a>}
      {map && <a className="soft-button" href={map} target="_blank" rel="noopener noreferrer"><Navigation size={14} /> Directions</a>}
    </div>
    <dl className="jobs-facts">
      {d.scheduledAt && <div><dt>When</dt><dd>{when(d.scheduledAt)}</dd></div>}
      {d.address && <div><dt>Where</dt><dd><MapPin size={12} aria-hidden /> {d.address}</dd></div>}
      {d.customer && <div><dt>Customer</dt><dd>{d.customer.accountRef} · {d.customer.name}</dd></div>}
      {d.incident && <div><dt>Incident</dt><dd>{d.incident.title} · {d.incident.severity.toLowerCase()} · {d.incident.status.toLowerCase().replace(/_/g, " ")}</dd></div>}
      {d.serviceRequest && <div><dt>Request</dt><dd>#{d.serviceRequest.id} · {d.serviceRequest.plan?.name ?? "plan not chosen"} · {d.serviceRequest.stage.toLowerCase()}</dd></div>}
      {d.ont && <div><dt>ONU now</dt><dd className="nms-mono">{d.ont.serial ?? "—"} · {d.ont.device.name} ONU {d.ont.ontId} · {d.ont.status.toLowerCase()}{d.ont.rxDbm !== null ? ` · ${d.ont.rxDbm.toFixed(1)} dBm` : ""}</dd></div>}
      <div><dt>Technician</dt><dd>{d.assignedTo?.displayName ?? "Not assigned"}</dd></div>
      {d.details && <div className="jobs-wide"><dt>Notes</dt><dd className="jobs-pre">{d.details}</dd></div>}
    </dl>
    {error && <div className="form-error" role="alert">{error}</div>}
    {failed.length > 0 && <div className="jobs-refused" role="alert"><strong><AlertTriangle size={13} aria-hidden /> Not accepted by FiberOps</strong>
      <ul>{failed.map((a) => <li key={a.id}><span>{a.kind === "MOVE" ? (a.status === "EN_ROUTE" ? "On my way" : "On site") : a.kind === "PHOTO" ? "A photo" : "Finishing the job"} ({when(a.at)}): {a.error}</span>
        <button type="button" className="text-action" onClick={() => void retry(a.id).then(field.sendNow)}>Try again</button>
        <button type="button" className="text-action danger-action" onClick={() => { if (window.confirm("Delete this change from the phone? It will not be sent.")) void discard(a.id).then(field.sendNow); }}>Discard</button></li>)}</ul>
      <p className="nms-sub">Usually the job was changed in the office meanwhile (reassigned, cancelled, materials no longer in the van). Call your dispatcher if unsure.</p></div>}

    {open && (mine || me?.canDispatch) && <div className="jobs-actions">
      {v.status === "ASSIGNED" && <button type="button" className="primary-button" disabled={!!busy} onClick={() => void move("EN_ROUTE")}>{busy === "EN_ROUTE" ? <LoaderCircle size={14} className="spin" /> : <Truck size={14} />} On my way</button>}
      {(v.status === "ASSIGNED" || v.status === "EN_ROUTE") && <button type="button" className={v.status === "EN_ROUTE" ? "primary-button" : "soft-button"} disabled={!!busy} onClick={() => void move("ON_SITE")}><MapPin size={14} /> On site</button>}
      {v.status !== "OPEN" && !finishing && <button type="button" className={v.status === "ON_SITE" ? "primary-button" : "soft-button"} onClick={() => setFinishing(true)}><CheckCircle2 size={14} /> Finish the job</button>}
    </div>}

    {me?.canDispatch && open && !d.serviceRequest && <div className="jobs-dispatch">
      <label><span className="field-label">Technician</span><select className="select-input" value={d.assignedTo?.id ?? ""} disabled={busy === "dispatch"} onChange={(e) => void dispatch({ assignedToId: e.target.value || null })}><option value="">Nobody</option>{technicians.map((t) => <option key={t.id} value={t.id}>{t.displayName}</option>)}</select></label>
      <button type="button" className="text-action danger-action" onClick={() => { const reason = window.prompt("Cancel this job? Say why.", ""); if (reason !== null) void dispatch({ cancel: true, reason }); }}>Cancel job</button>
    </div>}
    {me?.canDispatch && open && d.serviceRequest && <p className="nms-sub">Survey and installation jobs follow the connection request: assign or close them on the request.</p>}

    <h2 className="jobs-h2">Photos ({d.photos.length + pendingPhotos.length})</h2>
    <div className="jobs-photos">{d.photos.map((p) => <a key={p.id} href={p.url} target="_blank" rel="noopener noreferrer"><img src={p.url} alt={p.caption ?? "Job photo"} loading="lazy" /></a>)}
      {pendingPhotos.map((p) => <span key={p.id} className="jobs-photo-pending"><img src={p.url} alt="Photo not sent yet" /><small>{p.failed ? "refused" : "not sent yet"}</small></span>)}
      {open && (mine || me?.canDispatch) && <button type="button" className="jobs-photo-add" disabled={busy === "photo"} onClick={() => fileRef.current?.click()}>{busy === "photo" ? <LoaderCircle size={18} className="spin" /> : <Camera size={18} />}<span>Add photo</span></button>}</div>
    <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={(e) => void upload(e.target.files)} />

    {finishing && open && me && <FinishForm job={d} userId={me.id} onCancel={() => setFinishing(false)} onDone={async () => { setFinishing(false); await load(); }} />}

    {!open && <>
      <h2 className="jobs-h2">Outcome</h2>
      {finishedHere && <p className="bill-notice"><RefreshCw size={13} aria-hidden /> Finished on this phone; it will be sent when there is signal. Materials and the sign-off are recorded then.</p>}
      <p className="jobs-pre">{v.outcome ?? "—"}</p>
      {d.kind === "ONU_REPLACEMENT" && d.newSerial && <p className="nms-sub">ONU {d.oldSerial ?? "?"} → <strong className="nms-mono">{d.newSerial}</strong>. Register the new ONU on the OLT (Network monitoring → ONU discovery); it is matched to the customer by its serial.</p>}
      {d.materials.length > 0 && <><h2 className="jobs-h2">Materials</h2><ul className="bill-list">{d.materials.map((m) => <li key={m.id}>{m.type === "RETURN" ? "Back to van: " : ""}{m.quantity} {m.item.unit} {m.item.name}{m.serialNumber ? ` · ${m.serialNumber}` : ""}</li>)}</ul></>}
      {d.hasSignature && <><h2 className="jobs-h2">Signed by {d.signedByName}</h2><img className="jobs-signature-img" src={`/api/jobs/${d.id}/signature`} alt={`Signature of ${d.signedByName}`} /></>}
      <p className="nms-sub">{[d.arrivedAt && `On site ${when(d.arrivedAt)}`, d.doneAt && `finished ${when(d.doneAt)}`].filter(Boolean).join(", ")}</p>
    </>}
  </section>;
}

type Line = { key: number; itemId: string; quantity: string; serialNumber: string };

function FinishForm({ job, userId, onCancel, onDone }: { job: Detail; userId: string; onCancel: () => void; onDone: () => Promise<void> }) {
  const [outcome, setOutcome] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [newSerial, setNewSerial] = useState("");
  const [oldSerial, setOldSerial] = useState(job.oldSerial ?? "");
  const [signer, setSigner] = useState(job.customer?.name ?? job.serviceRequest?.name ?? "");
  const [signature, setSignature] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const stock = job.van?.stock ?? [];
  const item = (id: string) => stock.find((s) => s.itemId === id);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const sent = await queueAction({ kind: "COMPLETE", jobId: job.id, body: {
        outcome, materials: lines.filter((l) => l.itemId).map((l) => ({ itemId: l.itemId, quantity: Number(l.quantity) || 1, serialNumber: l.serialNumber || null })),
        ...(job.kind === "ONU_REPLACEMENT" ? { newSerial, oldSerial: oldSerial || null } : {}),
        ...(signature ? { signature, signedByName: signer } : {}),
      } }, userId);
      if (sent.state === "waiting") { setResult("Saved on this phone with no signal. It is sent by itself when the signal is back while FiberOps is open; materials leave the van then."); await onDone(); return; }
      const r = sent.answer as { used?: string[]; returned?: boolean; next?: string };
      setResult([r.used?.length ? `Taken from the van: ${r.used.join(", ")}.` : "", r.returned ? "The old ONU is back in the van as faulty." : "", r.next ?? ""].filter(Boolean).join(" "));
      await onDone();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to finish."); } finally { setBusy(false); }
  };
  if (result) return <p className="bill-notice"><CheckCircle2 size={13} aria-hidden /> Job finished. {result}</p>;
  return <form className="panel jobs-form jobs-finish" onSubmit={(e) => void submit(e)}>
    <div className="ops-panel-heading"><div><span className="eyebrow">FINISH</span><h2>What was done</h2></div><button type="button" className="icon-button small" aria-label="Close" onClick={onCancel}><X size={14} /></button></div>
    <label className="jobs-wide"><span className="field-label">What you found and did</span><textarea className="text-input" rows={4} required minLength={3} maxLength={4000} value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="e.g. Drop cable cut at the pole; spliced and tested, ONU light −19.8 dBm, customer online." /></label>

    {job.kind === "ONU_REPLACEMENT" && <>
      <label><span className="field-label">Serial of the new ONU</span><input className="text-input nms-mono" required maxLength={40} value={newSerial} onChange={(e) => setNewSerial(e.target.value.toUpperCase())} placeholder="e.g. VSOL12AB34CD" list="van-serials" /></label>
      <datalist id="van-serials">{stock.flatMap((s) => s.serials).map((s) => <option key={s} value={s} />)}</datalist>
      <label><span className="field-label">Serial of the old ONU</span><input className="text-input nms-mono" maxLength={40} value={oldSerial} onChange={(e) => setOldSerial(e.target.value.toUpperCase())} /></label>
    </>}

    <div className="jobs-wide"><span className="field-label"><Wrench size={12} aria-hidden /> Materials used {job.van ? `(from ${job.van.name})` : ""}</span>
      {!job.van ? <p className="nms-sub">No van or bag is set up for this technician in Inventory (a field store held by them), so materials cannot be recorded.</p> : <>
        {lines.map((l) => { const it = item(l.itemId); return <div key={l.key} className="jobs-line">
          <select className="select-input" value={l.itemId} onChange={(e) => setLines(lines.map((x) => x.key === l.key ? { ...x, itemId: e.target.value, serialNumber: "", quantity: "1" } : x))}><option value="">Choose…</option>{stock.map((s) => <option key={s.itemId} value={s.itemId}>{s.name} ({s.available} {s.unit})</option>)}</select>
          {it?.serialized ? <select className="select-input" required value={l.serialNumber} onChange={(e) => setLines(lines.map((x) => x.key === l.key ? { ...x, serialNumber: e.target.value } : x))}><option value="">Serial…</option>{it.serials.map((s) => <option key={s}>{s}</option>)}</select>
            : <input className="text-input" type="number" min={0.001} step="any" value={l.quantity} aria-label="Quantity" onChange={(e) => setLines(lines.map((x) => x.key === l.key ? { ...x, quantity: e.target.value } : x))} />}
          <button type="button" className="icon-button small" aria-label="Remove" onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Trash2 size={13} /></button>
        </div>; })}
        <button type="button" className="text-action" onClick={() => setLines([...lines, { key: Date.now(), itemId: "", quantity: "1", serialNumber: "" }])}><Plus size={12} /> Add material</button>
        {job.kind === "ONU_REPLACEMENT" && <p className="nms-sub">The new ONU is taken from the van by its serial if it is there; no need to add it again.</p>}
      </>}
    </div>

    <div className="jobs-wide"><span className="field-label">Customer sign-off (optional)</span>
      <label><span className="field-label">Name</span><input className="text-input" maxLength={120} value={signer} onChange={(e) => setSigner(e.target.value)} /></label>
      <SignaturePad onChange={setSignature} />
    </div>
    {error && <div className="form-error jobs-wide" role="alert">{error}</div>}
    <div className="form-actions jobs-wide"><button type="button" className="soft-button" onClick={onCancel}>Back</button><button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" /> : <CheckCircle2 size={13} />} Finish job</button></div>
  </form>;
}

/** Draw with a finger or mouse; exported as a small PNG. */
function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const drawn = useRef(false);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.offsetWidth * ratio; c.height = c.offsetHeight * ratio;
    const g = c.getContext("2d"); if (!g) return;
    g.scale(ratio, ratio); g.lineWidth = 2.2; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = "#111";
  }, []);
  const pos = (e: PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  const down = (e: PointerEvent<HTMLCanvasElement>) => { e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; const g = e.currentTarget.getContext("2d")!; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); };
  const moveTo = (e: PointerEvent<HTMLCanvasElement>) => { if (!drawing.current) return; const g = e.currentTarget.getContext("2d")!; const [x, y] = pos(e); g.lineTo(x, y); g.stroke(); drawn.current = true; };
  const up = () => { if (!drawing.current) return; drawing.current = false; if (drawn.current) onChange(ref.current!.toDataURL("image/png")); };
  const clear = () => { const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); drawn.current = false; onChange(null); };
  return <div className="jobs-signature">
    <canvas ref={ref} className="jobs-signature-pad" aria-label="Signature: draw here" onPointerDown={down} onPointerMove={moveTo} onPointerUp={up} onPointerLeave={up} />
    <button type="button" className="text-action" onClick={clear}>Clear</button>
  </div>;
}
