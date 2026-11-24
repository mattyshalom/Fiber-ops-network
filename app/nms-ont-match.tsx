"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, LoaderCircle, Upload } from "lucide-react";

/**
 * Matching many ONTs to customers at once (docs/p7-nms.md §29): suggestions from
 * ONT descriptions to confirm in batches, or an imported list of serial + account.
 */

type Suggestion = { customerId: string; accountRef: string; name: string; score: number; reason: string };
type Row = { id: string; port: string; ontId: number; serial: string | null; description: string | null; status: string; suggestions: Suggestion[]; confident: boolean };
type Suggestions = { unmatched: number; withSuggestion: number; confident: number; withoutDescription: number; rows: Row[] };
type ImportRow = { line: number; serial: string | null; ref: string | null; outcome: string; olt: string | null; customer: string | null };
type ImportResult = { summary: Record<string, number>; rows?: ImportRow[]; linked?: number };

const OUTCOME: Record<string, string> = { LINK: "Will link", CHANGE: "Will change the link", SAME: "Already linked", NO_ONT: "No ONT with this serial", NO_CUSTOMER: "No customer with this account", DUPLICATE: "Serial listed twice", INVALID: "Serial or account missing" };

async function api<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export function OntMatcher({ deviceId, onDone }: { deviceId: string; onDone: () => void }) {
  const [tab, setTab] = useState<"suggest" | "import">("suggest");
  return <div className="nms-ont-match">
    <div className="nms-ont-filters" role="tablist">
      <button type="button" role="tab" aria-selected={tab === "suggest"} className={`nms-chip ${tab === "suggest" ? "active" : ""}`} onClick={() => setTab("suggest")}>Suggestions from descriptions</button>
      <button type="button" role="tab" aria-selected={tab === "import"} className={`nms-chip ${tab === "import" ? "active" : ""}`} onClick={() => setTab("import")}>Import a list (serial + account)</button>
    </div>
    {tab === "suggest" ? <SuggestTab deviceId={deviceId} onDone={onDone} /> : <ImportTab onDone={onDone} />}
  </div>;
}

function SuggestTab({ deviceId, onDone }: { deviceId: string; onDone: () => void }) {
  const [v, setV] = useState<Suggestions | null>(null);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api<Suggestions>(`/api/nms/devices/${deviceId}/onts/suggestions`).then((d) => {
    setV(d);
    setPick(Object.fromEntries(d.rows.filter((r) => r.confident).map((r) => [r.id, r.suggestions[0].customerId])));
  }).catch((e) => setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to load." }));
  useEffect(() => { void load(); }, [deviceId]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggested = useMemo(() => v?.rows.filter((r) => r.suggestions.length) ?? [], [v]);
  const chosen = Object.entries(pick).filter(([, c]) => c);
  const link = async () => {
    setBusy(true); setMsg(null);
    try { const r = await api<{ linked: number }>("/api/nms/onts/match", { links: chosen.map(([ontId, customerId]) => ({ ontId, customerId })) }); setMsg({ ok: true, text: `${r.linked} ONT${r.linked === 1 ? "" : "s"} linked.` }); await load(); onDone(); }
    catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to link." }); } finally { setBusy(false); }
  };
  if (!v) return msg ? <div className="form-error">{msg.text}</div> : <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Looking for matches…</div>;
  return <div className="nms-ont-match-body">
    <p className="nms-hint">{v.unmatched} ONTs have no customer. {v.withSuggestion} have a likely customer in their description ({v.confident} clear ones are ticked){v.withoutDescription ? `; ${v.withoutDescription} have no description — use the import or link them on their row` : ""}. Check the ticked ones, change any that are wrong, then link.</p>
    {!suggested.length ? <div className="ops-empty">No suggestions: the descriptions do not contain customer names, phone numbers or account numbers. Import a list instead.</div>
      : <div className="table-wrap"><table className="data-table nms-ont-table">
        <thead><tr><th></th><th>Port · ONT</th><th>Description</th><th>Customer</th><th>Why</th></tr></thead>
        <tbody>{suggested.map((r) => {
          const sel = pick[r.id] ?? "";
          const s = r.suggestions.find((x) => x.customerId === sel);
          return <tr key={r.id}>
            <td><input type="checkbox" aria-label={`Link ONT ${r.ontId}`} checked={!!sel} onChange={(e) => setPick({ ...pick, [r.id]: e.target.checked ? r.suggestions[0].customerId : "" })} /></td>
            <td className="nms-mono">{r.port} · {r.ontId}<small className="nms-sub">{r.serial}</small></td>
            <td className="nms-ont-desc" title={r.description ?? undefined}>{r.description}</td>
            <td><select className="select-input" value={sel} onChange={(e) => setPick({ ...pick, [r.id]: e.target.value })}>
              <option value="">— not this —</option>{r.suggestions.map((x) => <option key={x.customerId} value={x.customerId}>{x.accountRef} · {x.name}</option>)}</select></td>
            <td className="nms-sub">{(s ?? r.suggestions[0]).reason}</td>
          </tr>;
        })}</tbody></table></div>}
    <div className="nms-ont-match-actions">
      <button type="button" className="primary-button" disabled={busy || !chosen.length} onClick={() => void link()}>{busy ? <LoaderCircle size={13} className="spin" aria-hidden /> : <CheckCircle2 size={13} aria-hidden />} Link {chosen.length} selected</button>
      {msg && <span className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</span>}
    </div>
  </div>;
}

function ImportTab({ onDone }: { onDone: () => void }) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (apply: boolean) => {
    setBusy(apply ? "apply" : "preview"); setMsg(null);
    try {
      const r = await api<ImportResult>("/api/nms/onts/import", { text, apply });
      if (apply) { setMsg({ ok: true, text: `${r.linked} ONT${r.linked === 1 ? "" : "s"} linked.` }); setPreview(null); onDone(); } else setPreview(r);
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Unable to read the list." }); } finally { setBusy(""); }
  };
  const readFile = async (f: File | undefined) => { if (f) { setText(await f.text()); setPreview(null); } };
  const willLink = (preview?.summary.LINK ?? 0) + (preview?.summary.CHANGE ?? 0);
  return <div className="nms-ont-match-body">
    <p className="nms-hint">A CSV with a header row: the ONT serial (<span className="nms-mono">serial</span>, as on the label, e.g. HWTC9D52A4A4 or ZTEGDA515910) and the customer (<span className="nms-mono">account</span> number or PPPoE <span className="nms-mono">username</span>). Works across all your OLTs. Nothing changes until you press Link.</p>
    <div className="nms-ont-match-actions">
      <label className="soft-button nms-upload"><Upload size={13} aria-hidden /> Choose a CSV file<input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => void readFile(e.target.files?.[0])} /></label>
      <span className="nms-sub">or paste it below</span>
    </div>
    <textarea id="ont-import-text" className="text-input nms-mono" rows={6} placeholder={"serial,account\nHWTC9D52A4A4,TN-00012\nZTEGDA515910,IFB400"} value={text} onChange={(e) => { setText(e.target.value); setPreview(null); }} />
    <div className="nms-ont-match-actions">
      <button type="button" className="soft-button" disabled={!!busy || !text.trim()} onClick={() => void run(false)}>{busy === "preview" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Preview</button>
      {preview && <button type="button" className="primary-button" disabled={!!busy || !willLink} onClick={() => void run(true)}>{busy === "apply" ? <LoaderCircle size={13} className="spin" aria-hidden /> : <CheckCircle2 size={13} aria-hidden />} Link {willLink}</button>}
      {msg && <span className={msg.ok ? "bill-notice" : "form-error"} role="status">{msg.text}</span>}
    </div>
    {preview && <>
      <p className="nms-sub">{Object.entries(preview.summary).filter(([, n]) => n).map(([k, n]) => `${OUTCOME[k] ?? k}: ${n}`).join(" · ")}</p>
      <div className="table-wrap"><table className="data-table"><thead><tr><th className="num">Line</th><th>Serial</th><th>Account</th><th>Result</th><th>ONT</th><th>Customer</th></tr></thead>
        <tbody>{preview.rows?.slice(0, 300).map((r) => <tr key={r.line}><td className="num">{r.line}</td><td className="nms-mono">{r.serial ?? "—"}</td><td>{r.ref ?? "—"}</td>
          <td className={r.outcome === "LINK" || r.outcome === "CHANGE" ? "tone-ok-ink" : r.outcome === "SAME" ? "" : "tone-warn-ink"}>{OUTCOME[r.outcome] ?? r.outcome}</td><td>{r.olt ?? "—"}</td><td>{r.customer ?? "—"}</td></tr>)}</tbody></table></div>
    </>}
  </div>;
}
