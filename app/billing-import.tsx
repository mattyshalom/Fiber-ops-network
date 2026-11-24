"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, LoaderCircle, Upload, XCircle } from "lucide-react";

/** Import existing subscribers and switch them to RADIUS (docs/p9-billing.md §19). */

type Profile = { key: string; label: string; count: number; planId: string | null };
type Row = { line: number; username: string; customer: string; plan: string | null; action: "CREATE" | "SKIP" | "ERROR"; reason: string | null; newCustomer: boolean; status: string | null };
type Preview = { rows: Row[]; unknownColumns: string[]; profiles: Profile[]; plans: Array<{ id: string; name: string }>; summary: { total: number; create: number; skip: number; errors: number; newCustomers: number; monthlyKobo: number } };
type Cut = { id: string; username: string; customer: string; status: string; router: string | null; onRadius: boolean; firstRadiusLoginAt: string | null; lastAttempt: { at: string; reply: string } | null };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}
const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG")}`;
const endOfMonth = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 0).toISOString().slice(0, 10); };
function CopyBlock({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <div><div className="bill-row"><strong>{label}</strong><button type="button" className="text-action" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}><Copy size={11} aria-hidden /> {done ? "Copied" : "Copy"}</button></div><pre className="bill-pre">{text}</pre></div>;
}

export function BillingImport({ nas }: { nas: Array<{ id: string; name: string; ipAddress: string }> }) {
  const [format, setFormat] = useState<"routeros" | "csv">("routeros");
  const [text, setText] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [paidUntil, setPaidUntil] = useState(endOfMonth());
  const [disabled, setDisabled] = useState<"SUSPENDED" | "SKIP">("SUSPENDED");
  const [nasId, setNasId] = useState(nas[0]?.id ?? "");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<{ created: number; customersCreated: number; skipped: number; errors: number } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const body = (action: "preview" | "apply") => JSON.stringify({ action, format, text, mapping, defaultPaidUntil: paidUntil ? new Date(`${paidUntil}T23:59:59+01:00`).toISOString() : null, disabled, nasId: nasId || null });
  const run = async (action: "preview" | "apply") => {
    if (action === "apply" && !window.confirm(`Import ${preview?.summary.create ?? 0} subscriber(s)? Nothing is sent to any router: they keep logging in with their local secrets until you switch them over.`)) return;
    setBusy(action); setError("");
    try {
      if (action === "preview") { const p = await api<Preview>("/api/billing/import", { method: "POST", body: body("preview") }); setPreview(p); setMapping(Object.fromEntries(p.profiles.filter((x) => x.planId).map((x) => [x.key, x.planId!]))); setResult(null); }
      else { setResult(await api("/api/billing/import", { method: "POST", body: body("apply") })); setPreview(null); setText(""); }
    } catch (e) { setError(e instanceof Error ? e.message : "Import failed."); } finally { setBusy(""); }
  };
  const repreview = async (next: Record<string, string>) => { setMapping(next); setBusy("preview"); try { const p = await api<Preview>("/api/billing/import", { method: "POST", body: JSON.stringify({ ...JSON.parse(body("preview")), mapping: next }) }); setPreview(p); } catch (e) { setError(e instanceof Error ? e.message : "Preview failed."); } finally { setBusy(""); } };
  const file = (f: File | undefined) => { if (!f) return; if (f.name.toLowerCase().endsWith(".csv")) setFormat("csv"); void f.text().then(setText); };

  return <section className="panel ops-panel bill-cycle">
    <div className="bill-mode dry"><Upload size={18} aria-hidden /><div><strong>Bring your existing PPPoE customers in — with the user names and passwords already on their devices</strong>
      <p>Importing only writes to this app; your routers keep using their local secrets (they are checked before RADIUS), so no connection changes. Afterwards you switch customers to RADIUS a few at a time below, each with a one-line undo.</p></div></div>

    <h3 className="bill-h3">1. Paste or upload</h3>
    <div className="bill-row">
      <label><span className="field-label">Format</span><select className="select-input" value={format} onChange={(e) => setFormat(e.target.value as "routeros" | "csv")}><option value="routeros">MikroTik export</option><option value="csv">CSV</option></select></label>
      <label><span className="field-label">File (optional)</span><input className="text-input" type="file" accept=".rsc,.txt,.csv" onChange={(e) => file(e.target.files?.[0])} /></label>
    </div>
    <p className="bill-lead">{format === "routeros"
      ? <>On each router&apos;s terminal run <code>/ppp secret export show-sensitive</code> and paste all of it (passwords are only shown with <code>show-sensitive</code>). Comments become customer names; profiles are matched to plans.</>
      : <>Columns (first line): <code>username, password</code> and optionally <code>account, name, phone, email, plan, static_ip, paid_until (YYYY-MM-DD), balance, status</code>.</>} Passwords are turned into hashes straight away; this text is not kept.</p>
    <textarea className="text-input bill-import-text" rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={format === "routeros" ? "/ppp secret\nadd comment=\"Ada Obi\" name=ifb400 password=... profile=Net-Starter service=pppoe" : "account,name,phone,username,password,plan,paid_until\nTN-0042,Ada Obi,0803...,ifb400,...,Net Starter,2026-12-01"} spellCheck={false} />
    <div className="bill-row">
      <label><span className="field-label">Paid until (when the row has none)</span><input className="text-input" type="date" value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} /></label>
      <label><span className="field-label">Disabled secrets</span><select className="select-input" value={disabled} onChange={(e) => setDisabled(e.target.value as "SUSPENDED" | "SKIP")}><option value="SUSPENDED">Import as suspended</option><option value="SKIP">Leave out</option></select></label>
      <label><span className="field-label">Their router</span><select className="select-input" value={nasId} onChange={(e) => setNasId(e.target.value)}><option value="">Not set</option>{nas.map((n) => <option key={n.id} value={n.id}>{n.name} · {n.ipAddress}</option>)}</select></label>
      <button type="button" className="primary-button" disabled={!text.trim() || !!busy} onClick={() => void run("preview")}>{busy === "preview" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Preview</button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}

    {preview && <>
      <h3 className="bill-h3">2. Check and import</h3>
      <div className="bill-row">{preview.profiles.map((p) => <label key={p.key}><span className="field-label">&ldquo;{p.label}&rdquo; ({p.count}) → plan</span>
        <select className="select-input" value={mapping[p.key] ?? ""} onChange={(e) => void repreview({ ...mapping, [p.key]: e.target.value })}><option value="">Choose…</option>{preview.plans.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}</select></label>)}</div>
      {preview.unknownColumns.length > 0 && <p className="bill-lead">Columns not used: {preview.unknownColumns.join(", ")}.</p>}
      <p className="bill-notice"><strong>{preview.summary.create}</strong>&nbsp;to import ({preview.summary.newCustomers} new customers, {naira(preview.summary.monthlyKobo)} a month) · {preview.summary.skip} left out · {preview.summary.errors} need fixing</p>
      <div className="table-wrap bill-import-table"><table className="data-table"><thead><tr><th>Line</th><th>User name</th><th>Customer</th><th>Plan</th><th>Result</th></tr></thead>
        <tbody>{preview.rows.map((r) => <tr key={r.line} className={r.action === "ERROR" ? "bill-row-error" : r.action === "SKIP" ? "muted" : ""}><td>{r.line}</td><td className="nms-mono">{r.username || "—"}</td><td>{r.customer}{r.newCustomer && r.action === "CREATE" ? <small className="nms-sub">new customer</small> : null}</td><td>{r.plan ?? "—"}</td>
          <td>{r.action === "CREATE" ? <span className="bill-online"><CheckCircle2 size={11} aria-hidden /> import{r.status === "SUSPENDED" ? " (suspended)" : ""}</span> : r.action === "SKIP" ? <span className="nms-sub">left out: {r.reason}</span> : <span className="tone-bad-ink"><XCircle size={11} aria-hidden /> {r.reason}</span>}</td></tr>)}</tbody></table></div>
      <div className="bill-row"><button type="button" className="primary-button" disabled={!preview.summary.create || !!busy} onClick={() => void run("apply")}>{busy === "apply" ? <LoaderCircle size={13} className="spin" aria-hidden /> : null} Import {preview.summary.create} subscriber{preview.summary.create === 1 ? "" : "s"}</button>
        {preview.summary.errors > 0 && <span className="bill-lead">Rows that need fixing are left out; fix them and import again (imported ones are then skipped).</span>}</div>
    </>}
    {result && <p className="bill-notice" role="status"><CheckCircle2 size={12} aria-hidden /> Imported {result.created} subscriber(s), {result.customersCreated} new customer(s); {result.skipped} left out, {result.errors} with errors. Nothing was sent to any router.</p>}

    <Cutover />
  </section>;
}

function Cutover() {
  const [rows, setRows] = useState<Cut[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"NEXT_RECONNECT" | "NOW">("NEXT_RECONNECT");
  const [cmds, setCmds] = useState<{ move: string; undo: string } | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<{ rows: Cut[] }>("/api/billing/import/cutover").then((d) => setRows(d.rows)).catch(() => setRows([])), []);
  useEffect(() => { void load(); const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000); return () => clearInterval(t); }, [load]);
  const commands = async () => { setError(""); try { setCmds(await api("/api/billing/import/cutover", { method: "POST", body: JSON.stringify({ usernames: [...picked], mode }) })); } catch (e) { setError(e instanceof Error ? e.message : "Unable to prepare the commands."); } };
  if (!rows) return null;
  const waiting = rows.filter((r) => !r.onRadius);
  return <>
    <h3 className="bill-h3">3. Switch to RADIUS</h3>
    {!rows.length ? <p className="bill-lead">Imported subscribers appear here.</p> : <>
      <p className="bill-lead"><strong>{rows.length - waiting.length} of {rows.length}</strong> imported subscribers already log in through RADIUS. Start with a few (staff or friendly customers), check they reconnect, then move the rest in groups. Moving <em>disables</em> the local secret (not deleted), so undo is one line.</p>
      <div className="bill-row">
        <button type="button" className="text-action" onClick={() => setPicked(new Set(waiting.slice(0, 5).map((r) => r.username)))}>Pick 5 for a pilot</button>
        <button type="button" className="text-action" onClick={() => setPicked(new Set(waiting.map((r) => r.username)))}>Pick all not yet moved ({waiting.length})</button>
        <button type="button" className="text-action" onClick={() => setPicked(new Set())}>Clear</button>
        <label><span className="field-label">When</span><select className="select-input" value={mode} onChange={(e) => setMode(e.target.value as "NEXT_RECONNECT" | "NOW")}><option value="NEXT_RECONNECT">At their next reconnect (no interruption)</option><option value="NOW">Now (a few seconds&apos; reconnect)</option></select></label>
        <button type="button" className="primary-button" disabled={!picked.size} onClick={() => void commands()}>Commands for {picked.size}</button>
      </div>
      {error && <div className="form-error">{error}</div>}
      {cmds && <><CopyBlock label="Move to RADIUS (MikroTik terminal)" text={cmds.move} /><CopyBlock label="Undo (if one does not reconnect)" text={cmds.undo} /></>}
      <div className="table-wrap bill-import-table"><table className="data-table"><thead><tr><th></th><th>User name</th><th>Customer</th><th>Router</th><th>On RADIUS</th><th>Last RADIUS login attempt</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td><input type="checkbox" checked={picked.has(r.username)} disabled={r.onRadius} onChange={(e) => { const n = new Set(picked); if (e.target.checked) n.add(r.username); else n.delete(r.username); setPicked(n); }} aria-label={`Pick ${r.username}`} /></td>
          <td className="nms-mono">{r.username}</td><td>{r.customer}</td><td>{r.router ?? "—"}</td>
          <td>{r.onRadius ? <span className="bill-online"><CheckCircle2 size={11} aria-hidden /> yes, since {new Date(r.firstRadiusLoginAt!).toLocaleDateString()}</span> : <span className="nms-sub">not yet (local secret)</span>}</td>
          <td>{r.lastAttempt ? <span className={r.lastAttempt.reply === "Access-Accept" ? "" : "tone-bad-ink"}>{new Date(r.lastAttempt.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {r.lastAttempt.reply === "Access-Accept" ? "accepted" : "REJECTED — undo and check its password / login method"}</span> : "—"}</td></tr>)}</tbody></table></div>
    </>}
  </>;
}
