"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowUpRight, LoaderCircle, RefreshCw } from "lucide-react";
import type { DepartmentHome as Home, Figure, ListRow } from "@/lib/department-home";

/**
 * A department's home dashboard (lib/department-home.ts): its figures, each opening the screen
 * where that work is done, and short lists of what to do next. Refreshes every minute.
 */

const TONE_WORD: Record<string, string> = { bad: "needs action", warn: "check", ok: "fine" };

function Tile({ f, onOpen }: { f: Figure; onOpen: (w: string) => void }) {
  const body = <><span>{f.label}</span><strong>{f.value}</strong>{f.note && <small>{f.note}</small>}
    {f.tone && f.tone !== "ok" && <em className={`dept-flag ${f.tone}`}><AlertTriangle size={11} aria-hidden /> {TONE_WORD[f.tone]}</em>}</>;
  return f.open
    ? <button type="button" className={`bill-tile dept-tile ${f.tone ?? ""}`} onClick={() => onOpen(f.open!)} title="Open">{body}<ArrowUpRight size={12} className="dept-go" aria-hidden /></button>
    : <div className={`bill-tile static dept-tile ${f.tone ?? ""}`}>{body}</div>;
}

function Row({ r }: { r: ListRow }) {
  return <li className={r.tone ?? ""}>{r.tone === "bad" && <AlertTriangle size={12} aria-hidden />}<span><strong>{r.text}</strong>{r.sub && <small>{r.sub}</small>}</span></li>;
}

export function DepartmentHome({ userName, onOpen }: { userName: string; onOpen: (workspace: string) => void }) {
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState("");
  const [at, setAt] = useState<Date | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/department/home", { credentials: "include", cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { error?: string }).error ?? "Unable to load.");
      setHome(d as Home); setError(""); setAt(new Date());
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return <div className="bill-workspace dept-home">
    <div className="workspace-title"><span className="eyebrow">{home ? home.name.toUpperCase() : "DASHBOARD"}</span><h1>{greeting}, {userName.split(" ")[0]}</h1>
      <p className="bill-lead">What needs your department now. Click a figure to open where the work is.
        {at && <> Updated {at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} <button type="button" className="text-action" onClick={() => void load()} aria-label="Refresh"><RefreshCw size={11} aria-hidden /> refresh</button></>}</p></div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!home ? !error && <div className="ops-loading"><LoaderCircle size={15} className="spin" /> Loading…</div> : <>
      {home.notice && <p className="dept-notice" role="status"><AlertTriangle size={13} aria-hidden /> {home.notice}</p>}
      {!home.sections.length && <div className="ops-empty">Nothing to show yet: the modules this department works with are not switched on.</div>}
      {home.sections.map((s) => <section key={s.title} className="panel ops-panel dept-section">
        <div className="bill-form-head"><div><span className="eyebrow">{s.title.toUpperCase()}</span></div></div>
        {s.figures.length > 0 && <div className="bill-tiles dept-tiles">{s.figures.map((f) => <Tile key={f.label} f={f} onOpen={onOpen} />)}</div>}
        {s.list && <div className="dept-list">
          <div className="dept-list-head"><h3 className="acc-h">{s.list.title}</h3>{s.list.open && <button type="button" className="text-action" onClick={() => onOpen(s.list!.open!)}>Open <ArrowUpRight size={11} aria-hidden /></button>}</div>
          {!s.list.rows.length ? <div className="ops-empty">{s.list.empty}</div> : <ul>{s.list.rows.map((r, i) => <Row key={i} r={r} />)}</ul>}
        </div>}
      </section>)}
    </>}
  </div>;
}
