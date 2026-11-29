"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Cable, CheckCircle2, LoaderCircle, Route, Siren, Unlink, UsersRound } from "lucide-react";

/**
 * Fibre correlation on screen (docs/p7-nms.md §25): the fibre a port lights and
 * everything it feeds (interface page), and the customers behind a port-down or
 * device-down alarm with a ready incident (alarm timeline).
 */

type Link = { interfaceId: string; interfaceName: string; endpointId: string; strand: string; cableName: string; farEnd: string | null };
type Customer = { id: string; accountRef: string; name: string; status: string; via: string };
export type Impact = {
  links: Link[]; customers: Customer[]; unlinkedPorts: number;
  cables: Array<{ id: string; code: string; name: string; strands: number }>;
  boxes: Array<{ id: string; code: string; name: string; type: string }>;
  splitters: Array<{ id: string; name: string; ratio: number; box: string | null }>;
  stops: Array<{ label: string; ends: number }>;
  pops: Array<{ id: string; code: string; name: string }>;
};
type Candidate = { id: string; strand: string; cableName: string; farEnd: string | null; linkedTo: string | null; linkedInterfaceId: string | null };
type PortFibre = { site: { id: string; code: string; name: string; type: string } | null; canLink: boolean; link: Link | null; links?: Link[]; impact: Impact; candidates: Candidate[] | null };
type Draft = { assetId: string | null; deviceId?: string | null; servingPopId: string | null; regionId: string | null; title: string; description: string; category: string; severity: string; customerIds: string[] };
type AlarmImpactData = { scope: "PORT" | "DEVICE" | "PON"; impact: Impact; incident: { canOpen: boolean; reason: string | null; linked: { id: string; title: string; status: string; fromAlarm: boolean } | null; regions: Array<{ id: string; name: string }>; draft: Draft } };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}
const BOX_LABEL: Record<string, string> = { CLOSURE: "closure", TERMINAL: "FAT", FAT: "FAT", MANHOLE: "manhole", HANDHOLE: "handhole", POLE: "pole", CABINET: "cabinet", FDT: "FDT", ODF: "ODF" };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Counts, where the records stop, boxes and customers: shared by the port and the alarm view. */
export function ImpactSummary({ impact, compact = false }: { impact: Impact; compact?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? impact.customers : impact.customers.slice(0, compact ? 8 : 25);
  const boxCounts = new Map<string, number>();
  for (const b of impact.boxes) { const k = BOX_LABEL[b.type] ?? b.type.toLowerCase(); boxCounts.set(k, (boxCounts.get(k) ?? 0) + 1); }
  return <div className="nms-fibre-impact">
    <div className="nms-fibre-counts">
      <span><UsersRound size={13} aria-hidden /><strong>{impact.customers.length}</strong> customer{impact.customers.length === 1 ? "" : "s"}</span>
      <span><Cable size={13} aria-hidden /><strong>{impact.cables.length}</strong> cable{impact.cables.length === 1 ? "" : "s"}</span>
      {[...boxCounts.entries()].map(([k, n]) => <span key={k}><Route size={13} aria-hidden /><strong>{n}</strong> {k}{n === 1 ? "" : k.endsWith("s") ? "" : "s"}</span>)}
      {impact.splitters.length > 0 && <span><strong>{impact.splitters.length}</strong> splitter{impact.splitters.length === 1 ? "" : "s"}</span>}
    </div>
    {impact.stops.length > 0 && <p className="nms-fibre-warn" role="note"><AlertTriangle size={12} aria-hidden /> The fibre records stop at {impact.stops.map((s) => `${s.label}${s.ends > 1 ? ` (${s.ends} strand ends)` : ""}`).join("; ")} — nothing is recorded beyond, so more customers may be affected.</p>}
    {impact.unlinkedPorts > 0 && impact.links.length > 0 && <p className="nms-fibre-warn" role="note"><AlertTriangle size={12} aria-hidden /> {plural(impact.unlinkedPorts, "other port")} of this device {impact.unlinkedPorts === 1 ? "is" : "are"} not linked to fibre and not counted.</p>}
    {impact.pops.length > 0 && <p className="nms-meter-caption nms-ifview-wrap">The fibre also reaches {impact.pops.map((p) => `${p.name} (${p.code})`).join(", ")}; the trace stops there.</p>}
    {impact.boxes.length > 0 && <p className="nms-fibre-boxes"><span className="field-label">On the path</span> {impact.boxes.slice(0, compact ? 10 : 40).map((b) => <span key={b.id} className="nms-chip static" title={`${b.name} · ${BOX_LABEL[b.type] ?? b.type}`}>{b.code}</span>)}{impact.boxes.length > (compact ? 10 : 40) ? <small> +{impact.boxes.length - (compact ? 10 : 40)} more</small> : null}</p>}
    {impact.customers.length > 0 && <div className="table-wrap"><table className="data-table nms-fibre-customers">
      <thead><tr><th>Account</th><th>Customer</th><th>Connected through</th></tr></thead>
      <tbody>{shown.map((c) => <tr key={c.id}><td className="nms-mono">{c.accountRef}</td><td>{c.name}{c.status !== "ACTIVE" && <small className="nms-sub"> · {c.status.toLowerCase()}</small>}</td><td>{c.via}</td></tr>)}</tbody>
    </table></div>}
    {impact.customers.length > shown.length && <button type="button" className="text-action" onClick={() => setAll(true)}>Show all {impact.customers.length} customers</button>}
  </div>;
}

/** Interface page: link the port to its fibre and see what it feeds. */
export function PortFibre({ interfaceId, onChanged }: { interfaceId: string; onChanged: () => Promise<unknown> }) {
  const [data, setData] = useState<PortFibre | null>(null);
  const [error, setError] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addChoice, setAddChoice] = useState("");
  const [addNote, setAddNote] = useState("");
  const load = () => api<PortFibre>(`/api/nms/interfaces/${interfaceId}/fibre`).then((d) => { setData(d); setError(""); }).catch((e) => setError(e instanceof Error ? e.message : "Unable to load the fibre."));
  useEffect(() => { void load(); }, [interfaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (fiberEndpointId: string | null) => {
    setBusy(true); setError("");
    try { await api(`/api/nms/interfaces/${interfaceId}`, { method: "PATCH", body: JSON.stringify({ fiberEndpointId }) }); setChoosing(false); setChoice(""); await load(); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to link the fibre."); }
    finally { setBusy(false); }
  };

  const change = async (body: Record<string, unknown>) => {
    setBusy(true); setError("");
    try { await api(`/api/nms/interfaces/${interfaceId}`, { method: "PATCH", body: JSON.stringify(body) }); setAdding(false); setAddChoice(""); setAddNote(""); await load(); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to change the fibre."); }
    finally { setBusy(false); }
  };

  if (!data) return <section className="nms-widget"><h3>Fibre and customers</h3><p className="nms-meter-caption">{error || <><LoaderCircle size={11} className="spin" aria-hidden /> Loading…</>}</p></section>;
  const free = (data.candidates ?? []).filter((c) => !c.linkedInterfaceId || c.linkedInterfaceId === interfaceId);
  return <section className="nms-widget nms-fibre">
    <h3>Fibre and customers</h3>
    {data.link
      ? <p className="nms-fibre-link"><Cable size={13} aria-hidden /> Lights <strong>{data.link.strand}</strong>{data.link.cableName ? ` (${data.link.cableName})` : ""}{data.link.farEnd ? <> towards <strong>{data.link.farEnd}</strong></> : ", far end not recorded"}
        {data.canLink && !choosing && <> · <button type="button" className="text-action" onClick={() => { setChoosing(true); setChoice(data.link!.endpointId); }}>Change</button> · <button type="button" className="text-action" disabled={busy} onClick={() => void save(null)}><Unlink size={11} aria-hidden /> Unlink</button></>}</p>
      : <p className="nms-meter-caption nms-ifview-wrap">{!data.site ? "This device has no site. Set its PoP (Edit device) to link this port to the fibre it lights." : data.site.type !== "POP" ? `This device's site, ${data.site.name}, is not a PoP; ports are linked at a PoP.` : "Not linked to fibre yet. Link this port to the strand it lights at the PoP to see the cables, boxes and customers it feeds — and who is affected when it goes down."}</p>}
    {data.canLink && data.site?.type === "POP" && (choosing || !data.link) && <div className="nms-fibre-choose">
      {free.length
        ? <><select className="select-input" value={choice} onChange={(e) => setChoice(e.target.value)} aria-label={`Strand at ${data.site.name} this port lights`}>
            <option value="">Choose a strand at {data.site.name}…</option>
            {(data.candidates ?? []).map((c) => <option key={c.id} value={c.id} disabled={!!c.linkedInterfaceId && c.linkedInterfaceId !== interfaceId}>{c.strand}{c.farEnd ? ` → ${c.farEnd}` : " → far end not placed"}{c.linkedTo && c.linkedInterfaceId !== interfaceId ? ` (used by ${c.linkedTo})` : ""}</option>)}
          </select>
          <button type="button" className="soft-button" disabled={!choice || busy} onClick={() => void save(choice)}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Cable size={13} aria-hidden />} Link</button>
          {choosing && <button type="button" className="text-action" onClick={() => setChoosing(false)}>Cancel</button>}</>
        : <p className="nms-meter-caption nms-ifview-wrap">No strand ends are recorded at {data.site.name} yet. Record where the feeder cables end at this PoP (Box records or the map) and they appear here.</p>}
    </div>}
    {(data.links ?? []).slice(1).map((l) => <p className="nms-fibre-link" key={l.endpointId}><Cable size={13} aria-hidden /> Also lights <strong>{l.strand}</strong>{l.farEnd ? <> towards <strong>{l.farEnd}</strong></> : ", far end not recorded"}
      {data.canLink && <> · <button type="button" className="text-action" disabled={busy} onClick={() => void change({ removeFiberEndpointId: l.endpointId })}>Unlink</button></>}</p>)}
    {data.canLink && data.link && !choosing && !adding && <button type="button" className="text-action" onClick={() => setAdding(true)}>+ Another core this port lights (through a splitter at the PoP)</button>}
    {adding && data.site && <div className="nms-fibre-choose">
      <select className="select-input" value={addChoice} onChange={(e) => setAddChoice(e.target.value)} aria-label="Another strand this port lights">
        <option value="">Choose a strand at {data.site.name}…</option>
        {(data.candidates ?? []).filter((c) => !c.linkedInterfaceId).map((c) => <option key={c.id} value={c.id}>{c.strand}{c.farEnd ? ` → ${c.farEnd}` : " → far end not placed"}</option>)}
      </select>
      <input className="text-input" placeholder="How (e.g. PoP splitter 1:8 output 2)" maxLength={120} value={addNote} onChange={(e) => setAddNote(e.target.value)} aria-label="How this core is reached" />
      <button type="button" className="soft-button" disabled={!addChoice || busy} onClick={() => void change({ addFiberEndpointId: addChoice, ...(addNote.trim() ? { fibreNote: addNote.trim() } : {}) })}><Cable size={13} aria-hidden /> Add</button>
      <button type="button" className="text-action" onClick={() => setAdding(false)}>Cancel</button>
    </div>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {(data.link || data.impact.customers.length > 0) && <ImpactSummary impact={data.impact} />}
  </section>;
}

/** Inside a port-down or device-down alarm: who is behind it, and open an incident. */
export function AlarmImpact({ alarmId }: { alarmId: string; canNote?: boolean }) {
  const [data, setData] = useState<AlarmImpactData | null>(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    api<AlarmImpactData>(`/api/nms/alarms/${alarmId}/impact`).then((d) => { setData(d); setDraft(d.incident.draft); }).catch((e) => setError(e instanceof Error ? e.message : "Unable to load the impact."));
  }, [alarmId]);

  const open = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    if (data?.incident.regions.length && !draft.regionId) { setError("Choose the region."); return; }
    setBusy(true); setError("");
    try {
      // The alarm is linked to the incident and noted on its timeline by the server (docs/p13 T3).
      const incident = await api<{ id: string; title: string }>("/api/incidents", { method: "POST", body: JSON.stringify({ ...draft, alarmId }) });
      setOpened(incident.title); setOpening(false);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to open the incident."); }
    finally { setBusy(false); }
  };

  if (!data) return <div className="nms-alarm-impact">{error ? <span className="form-error">{error}</span> : <span className="nms-meter-caption"><LoaderCircle size={11} className="spin" aria-hidden /> Tracing the fibre…</span>}</div>;
  const { impact, incident } = data;
  const nothing = !impact.links.length && !impact.customers.length;
  return <div className="nms-alarm-impact">
    <strong className="nms-alarm-impact-title"><Siren size={13} aria-hidden /> {nothing ? "Fibre impact unknown" : `Affects ${plural(impact.customers.length, "customer")}`}</strong>
    {nothing
      ? <p className="nms-meter-caption nms-ifview-wrap">{data.scope === "PORT" ? "This port is not linked to fibre or a customer. Open the port and link it to the strand it lights to see who is behind it." : "None of this device's ports is linked to fibre or a customer yet."}</p>
      : <>
        {impact.links.length > 0 && <p className="nms-meter-caption nms-ifview-wrap">{impact.links.map((l) => `${l.interfaceName} → ${l.strand}${l.farEnd ? ` towards ${l.farEnd}` : ""}`).join(" · ")}</p>}
        <ImpactSummary impact={impact} compact />
      </>}
    {opened && <p className="nms-fibre-ok" role="status"><CheckCircle2 size={12} aria-hidden /> Incident opened: {opened}. It is in Incidents &amp; maintenance with the affected customers attached.</p>}
    {incident.linked && !opened && <p className="nms-fibre-ok" role="status"><CheckCircle2 size={12} aria-hidden /> {incident.linked.fromAlarm ? "Incident opened automatically" : "Incident opened from this alarm"}: {incident.linked.title} ({incident.linked.status.replaceAll("_", " ").toLowerCase()}). See Incidents &amp; maintenance.</p>}
    {!opened && !opening && (incident.canOpen
      ? <button type="button" className="soft-button" onClick={() => setOpening(true)}><Siren size={13} aria-hidden /> Open incident{incident.draft.customerIds.length ? ` with ${plural(incident.draft.customerIds.length, "customer")}` : ""}</button>
      : incident.reason && <p className="nms-meter-caption nms-ifview-wrap">{incident.reason}</p>)}
    {opening && draft && <form className="nms-incident-form" onSubmit={(e) => void open(e)}>
      <label><span className="field-label">Title</span><input className="text-input" value={draft.title} maxLength={160} onChange={(e) => setDraft({ ...draft, title: e.target.value })} required /></label>
      <div className="nms-incident-row">
        {incident.regions.length > 0 && <label><span className="field-label">Region</span><select className="select-input" value={draft.regionId ?? ""} onChange={(e) => setDraft({ ...draft, regionId: e.target.value || null })} required>
          <option value="">Choose…</option>{incident.regions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>}
        <label><span className="field-label">Severity</span><select className="select-input" value={draft.severity} onChange={(e) => setDraft({ ...draft, severity: e.target.value })}>
          {["LOW", "MEDIUM", "HIGH", "CRITICAL"].map((s) => <option key={s} value={s}>{s[0] + s.slice(1).toLowerCase()}</option>)}</select></label>
        <label><span className="field-label">Category</span><select className="select-input" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })}>
          <option value="SERVICE_OUTAGE">Service outage</option><option value="CABLE_DAMAGE">Cable damage</option><option value="EQUIPMENT_FAILURE">Equipment failure</option><option value="POWER_FAILURE">Power failure</option><option value="OTHER">Other</option></select></label>
      </div>
      <label><span className="field-label">Description</span><textarea className="text-input" rows={5} value={draft.description} maxLength={5000} onChange={(e) => setDraft({ ...draft, description: e.target.value })} required /></label>
      <div className="nms-incident-row">
        <button type="submit" className="primary-button" disabled={busy}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : <Siren size={13} aria-hidden />} Open incident</button>
        <button type="button" className="text-action" onClick={() => setOpening(false)}>Cancel</button>
      </div>
    </form>}
    {error && <div className="form-error" role="alert">{error}</div>}
  </div>;
}
