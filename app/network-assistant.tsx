"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, Check, ChevronDown, CircleHelp, Eye, EyeOff, LoaderCircle, RefreshCw, Sparkles, X } from "lucide-react";

/** Network assistant: finds what is missing in the records, explains why, and applies the fix on request. */

type Suggestion = { key: string; kind: string; title: string; why: string; preview: string[]; boxCode?: string; adminOnly: boolean; lessLikely?: boolean };
type Health = { boxes: { serving: number; fed: number }; customers: { total: number; located: number; linked: number; traced: number };
  odfCores: { carryingCustomers: number; linkedToOlt: number }; pending: { splices: number; splitters: number }; score: number };
type Data = { suggestions: Suggestion[]; hiddenCount: number; canApplyAdmin: boolean; health: Health; notes: string[]; learning: { applied: number; dismissed: number } };

const GROUPS: Record<string, string> = {
  PENDING_APPROVAL: "Waiting for approval", NO_CABLE: "Boxes with no cable", FEED_FROM_SPLITTER: "Feed from the box upstream",
  FEED_FROM_ODF: "Feed from the ODF", ADD_SPLITTER: "Fed boxes without a splitter", MERGE_CUSTOMER: "Duplicate customers",
  LINK_CUSTOMER: "Customers to link", LINK_ODF_CORE: "ODF cores to link to the OLT", MATCH_ONT: "ONTs to match to customers", FIX_CODE: "Codes to correct",
};

async function api<T>(init?: RequestInit): Promise<T> {
  const r = await fetch("/api/assistant", { credentials: "include", headers: init?.body ? { "Content-Type": "application/json" } : undefined, ...init });
  const body = await r.json().catch(() => ({}));
  if (!r.ok && !body.results) throw new Error(body.error || "The assistant is unavailable.");
  return body as T;
}

function Meter({ label, value, of }: { label: string; value: number; of: number }) {
  const pct = of ? Math.round((value / of) * 100) : 100;
  return <div className="assistant-meter"><div className="assistant-meter-top"><span>{label}</span><strong>{value}/{of}</strong></div>
    <div className="assistant-meter-bar"><i style={{ width: `${pct}%` }} className={pct >= 90 ? "good" : pct >= 50 ? "mid" : "low"} /></div></div>;
}

export function NetworkAssistant({ onChanged }: { onChanged?: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [showLearned, setShowLearned] = useState(false);
  const load = useCallback(() => api<Data>().then((d) => { setData(d); setError(""); }).catch((e) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);

  const apply = async (keys: string[], label: string) => {
    setBusy(label); setError(""); setNotice([]);
    try {
      const r = await api<{ results: Array<{ ok: boolean; message: string }> }>({ method: "POST", body: JSON.stringify({ action: "apply", keys }) });
      setNotice(r.results.map((x) => `${x.ok ? "✓" : "✗"} ${x.message}`));
      await load(); onChanged?.();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not apply."); } finally { setBusy(null); }
  };
  const dismiss = async (s: Suggestion) => {
    const reason = window.prompt(`Dismiss "${s.title}"? Tell the assistant why (optional), so it learns:`, "");
    if (reason === null) return;
    setBusy(s.key);
    try { await api({ method: "POST", body: JSON.stringify({ action: "dismiss", key: s.key, reason: reason.trim() || undefined }) }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not dismiss."); } finally { setBusy(null); }
  };
  const restore = async () => { setBusy("restore"); try { await api({ method: "POST", body: JSON.stringify({ action: "restore" }) }); await load(); } finally { setBusy(null); } };

  if (!data) return <section className="panel assistant-panel"><div className="assistant-head"><Sparkles size={18} /><h2>Network assistant</h2></div>
    <p className="subtle-note">{error || <><LoaderCircle size={13} className="spin" /> Reading your network…</>}</p></section>;
  const h = data.health;
  const groups = Object.keys(GROUPS).map((kind) => ({ kind, items: data.suggestions.filter((s) => s.kind === kind) })).filter((g) => g.items.length);
  const allowed = (s: Suggestion) => !s.adminOnly || data.canApplyAdmin;

  return <section className="panel assistant-panel">
    <div className="assistant-head">
      <div className={`assistant-score ${h.score >= 90 ? "good" : h.score >= 60 ? "mid" : "low"}`} title="How complete your network records are"><strong>{h.score}</strong><small>/100</small></div>
      <div className="assistant-title"><h2><Sparkles size={17} /> Network assistant</h2>
        <p>{data.suggestions.length ? `${data.suggestions.length} suggestion${data.suggestions.length === 1 ? "" : "s"} to complete your records.` : "Nothing to suggest: your records are complete."} It learns your conventions and from what you apply or dismiss{data.learning.applied + data.learning.dismissed ? ` (${data.learning.applied} applied, ${data.learning.dismissed} dismissed so far)` : ""}.</p></div>
      <button type="button" className="soft-button" disabled={!!busy} onClick={() => void load()}><RefreshCw size={14} /> Refresh</button>
    </div>
    <div className="assistant-meters">
      <Meter label="Boxes fed from the PoP" value={h.boxes.fed} of={h.boxes.serving} />
      <Meter label="Customers traced end to end" value={h.customers.traced} of={h.customers.total} />
      <Meter label="Customers on the map" value={h.customers.located} of={h.customers.total} />
      <Meter label="ODF cores linked to the OLT" value={h.odfCores.linkedToOlt} of={h.odfCores.carryingCustomers} />
    </div>
    <button type="button" className="text-action assistant-learned-toggle" onClick={() => setShowLearned(!showLearned)}><Brain size={13} /> What I&apos;ve learned about your network <ChevronDown size={12} className={showLearned ? "flip" : ""} /></button>
    {showLearned && <ul className="assistant-learned">{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice.length > 0 && <div className="incident-notice" role="status">{notice.map((n) => <div key={n}>{n}</div>)}</div>}

    {groups.map((g) => <div className="assistant-group" key={g.kind}>
      <div className="assistant-group-head">
        <button type="button" className="assistant-group-toggle" onClick={() => setOpen({ ...open, [g.kind]: !(open[g.kind] ?? true) })} aria-expanded={open[g.kind] ?? true}>
          <ChevronDown size={13} className={(open[g.kind] ?? true) ? "" : "flip-up"} /> {GROUPS[g.kind]} <span className="assistant-count">{g.items.length}</span></button>
        {g.items.length > 1 && g.items.every(allowed) && <button type="button" className="soft-button" disabled={!!busy} onClick={() => { if (window.confirm(`Apply all ${g.items.length}?\n\n${g.items.map((s) => `• ${s.title}`).join("\n")}`)) void apply(g.items.map((s) => s.key), g.kind); }}>
          {busy === g.kind ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />} Apply all {g.items.length}</button>}
      </div>
      {(open[g.kind] ?? true) && <ul className="assistant-list">{g.items.map((s) => <li key={s.key} className={s.lessLikely ? "less" : ""}>
        <div className="assistant-item-main"><strong>{s.title}</strong><span className="assistant-why"><CircleHelp size={12} aria-hidden /> {s.why}</span>
          <ul className="assistant-preview">{s.preview.map((p) => <li key={p}>{p}</li>)}</ul></div>
        <div className="assistant-item-actions">
          <button type="button" className="primary-button" disabled={!!busy || !allowed(s)} title={allowed(s) ? undefined : "Needs an administrator"} onClick={() => void apply([s.key], s.key)}>
            {busy === s.key ? <LoaderCircle size={13} className="spin" /> : <Check size={13} />} Apply</button>
          <button type="button" className="text-action" disabled={!!busy} onClick={() => void dismiss(s)}><X size={12} /> Dismiss</button>
        </div>
      </li>)}</ul>}
    </div>)}
    <p className="subtle-note assistant-foot">Suggestions only write records in the app (splices, splitters, links); nothing is sent to any device. Everything applied is in the audit history.
      {data.hiddenCount > 0 && <> {data.hiddenCount} dismissed · <button type="button" className="text-action" disabled={!!busy} onClick={() => void restore()}>{busy === "restore" ? <EyeOff size={12} /> : <Eye size={12} />} Show them again</button></>}</p>
  </section>;
}
