"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Download, LoaderCircle } from "lucide-react";

/**
 * Technician time sheets (2026-12-01): hours from finished jobs (travel = On my way → On site, on site =
 * On site → finished), per person and day, with the jobs to check. Dispatchers see everyone or one
 * person; technicians see themselves. Excel download. API: /api/jobs/timesheets.
 */

type Day = { date: string; jobs: number; travel: number; onSite: number; total: number; firstStart: string | null; lastDone: string | null; flagged: number };
type Job = { id: string; kind: string; title: string; customer: string | null; date: string; onTheWay: string | null; onSiteAt: string | null; doneAtText: string | null; travel: number | null; onSite: number | null; total: number; flags: string[] };
type Person = { user: { id: string; displayName: string }; days: Day[]; jobs: Job[]; totals: { days: number; jobs: number; travel: number; onSite: number; total: number; flagged: number } };
type Data = { from: string; to: string; timeZone: string; canSeeEveryone: boolean; people: Person[] };

const hm = (m: number | null) => (m === null ? "—" : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayLabel = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

/** This week / last week (Monday to Sunday) and this month / last month, as local days. */
export function presetRange(preset: "week" | "lastWeek" | "month" | "lastMonth", today = new Date()) {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (preset === "week") return { from: iso(monday), to: iso(d) };
  if (preset === "lastWeek") { const s = new Date(monday); s.setDate(monday.getDate() - 7); const e = new Date(monday); e.setDate(monday.getDate() - 1); return { from: iso(s), to: iso(e) }; }
  if (preset === "month") return { from: iso(new Date(d.getFullYear(), d.getMonth(), 1)), to: iso(d) };
  return { from: iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)), to: iso(new Date(d.getFullYear(), d.getMonth(), 0)) };
}

export function TimeSheets({ technicians, onOpen }: { technicians: Array<{ id: string; displayName: string }>; onOpen: (id: string) => void }) {
  const [range, setRange] = useState(() => presetRange("week"));
  const [preset, setPreset] = useState<string>("week");
  const [userId, setUserId] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const query = `from=${range.from}&to=${range.to}${userId ? `&userId=${userId}` : ""}`;
  const load = useCallback(async () => {
    setError("");
    try {
      const r = await fetch(`/api/jobs/timesheets?${query}`, { credentials: "include" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d as { error?: string }).error ?? "Unable to load.");
      setData(d as Data);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); }
  }, [query]);
  useEffect(() => { void load(); }, [load]);
  const choose = (p: "week" | "lastWeek" | "month" | "lastMonth") => { setPreset(p); setRange(presetRange(p)); };

  return <div className="jobs-times">
    <div className="jobs-times-bar">
      <div className="nms-tabs" role="group" aria-label="Period">
        {([["week", "This week"], ["lastWeek", "Last week"], ["month", "This month"], ["lastMonth", "Last month"]] as const).map(([k, label]) =>
          <button key={k} type="button" className={`nms-chip ${preset === k ? "active" : ""}`} aria-pressed={preset === k} onClick={() => choose(k)}>{label}</button>)}
      </div>
      <label><span className="field-label">From</span><input className="text-input" type="date" value={range.from} max={range.to} onChange={(e) => { setPreset(""); setRange({ ...range, from: e.target.value }); }} /></label>
      <label><span className="field-label">To</span><input className="text-input" type="date" value={range.to} min={range.from} onChange={(e) => { setPreset(""); setRange({ ...range, to: e.target.value }); }} /></label>
      {data?.canSeeEveryone && <label><span className="field-label">Technician</span><select className="select-input" value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Everyone</option>{technicians.map((t) => <option key={t.id} value={t.id}>{t.displayName}</option>)}</select></label>}
      <a className="soft-button" href={`/api/jobs/timesheets?${query}&format=xlsx`}><Download size={13} aria-hidden /> Excel</a>
    </div>
    {error && <div className="form-error">{error}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div>
      : !data.people.length ? <div className="ops-empty">No finished jobs in this period.</div>
      : data.people.map((p) => <section key={p.user.id} className="panel jobs-times-person">
        <div className="jobs-times-head"><h2>{p.user.displayName}</h2>
          <span><strong>{hm(p.totals.total)}</strong> h · {p.totals.jobs} job{p.totals.jobs === 1 ? "" : "s"} on {p.totals.days} day{p.totals.days === 1 ? "" : "s"} · travel {hm(p.totals.travel)} · on site {hm(p.totals.onSite)}</span></div>
        <div className="table-wrap"><table className="data-table compact">
          <thead><tr><th>Day</th><th className="num">Jobs</th><th>First start</th><th>Last finish</th><th className="num">Travel</th><th className="num">On site</th><th className="num">Total</th></tr></thead>
          <tbody>{p.days.map((d) => <tr key={d.date}><td>{dayLabel(d.date)}{d.flagged ? <span className="jobs-unsent bad" title="Some jobs need checking"> <AlertTriangle size={10} aria-hidden /> {d.flagged}</span> : null}</td>
            <td className="num">{d.jobs}</td><td>{d.firstStart ?? "—"}</td><td>{d.lastDone ?? "—"}</td><td className="num">{hm(d.travel)}</td><td className="num">{hm(d.onSite)}</td><td className="num"><strong>{hm(d.total)}</strong></td></tr>)}</tbody>
          <tfoot><tr><th>Total</th><th className="num">{p.totals.jobs}</th><th></th><th></th><th className="num">{hm(p.totals.travel)}</th><th className="num">{hm(p.totals.onSite)}</th><th className="num">{hm(p.totals.total)}</th></tr></tfoot>
        </table></div>
        {p.totals.flagged > 0 && <details className="jobs-times-check"><summary>{p.totals.flagged} job{p.totals.flagged === 1 ? "" : "s"} to check</summary>
          <ul>{p.jobs.filter((j) => j.flags.length).map((j) => <li key={j.id}><button type="button" className="text-action" onClick={() => onOpen(j.id)}>#{j.id} {j.title}</button> <small className="nms-sub">{dayLabel(j.date)}: {j.flags.join("; ")}</small></li>)}</ul></details>}
      </section>)}
    <p className="nms-hint">Travel is from <strong>On my way</strong> to <strong>On site</strong>; on site is from <strong>On site</strong> to finishing. A job counts on the day it was finished ({data?.timeZone ?? "Africa/Lagos"} time). Jobs finished without pressing those buttons have no hours and are listed to check.</p>
  </div>;
}
