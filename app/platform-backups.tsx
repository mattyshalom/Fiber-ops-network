"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, DatabaseBackup, LoaderCircle } from "lucide-react";

/**
 * Database backups in the platform console (lib/backups.ts): last good backup, second location,
 * weekly restore test, what needs attention, and the recent runs written by scripts/db-backup.sh.
 */

type Run = { id: string; kind: string; ok: boolean; startedAt: string; finishedAt: string; file: string | null; bytes: number | null; copyOk: boolean | null; detail: string | null; counts: Record<string, number | null> | null };
type Status = {
  health: { state: "ok" | "late" | "failed" | "never"; test: "ok" | "failed" | "due" | "never"; copy: "ok" | "failed" | "off"; lastGood: string | null; lastTest: string | null; problems: string[] };
  runs: Run[];
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "never");
const size = (b: number | null) => (b === null ? "" : b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const minutes = (a: string, b: string) => { const s = Math.round((Date.parse(b) - Date.parse(a)) / 1000); return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`; };

export function PlatformBackups() {
  const [s, setS] = useState<Status | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch("/api/platform/backups", { credentials: "include" })
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error ?? "Unable to load backups."); setS(d as Status); })
      .catch((e) => setError(e instanceof Error ? e.message : "Unable to load backups."));
  }, []);

  return <section className="panel ops-panel platform-backups" aria-labelledby="backups-title">
    <div className="bill-form-head"><div><span className="eyebrow">SAFETY</span><h2 id="backups-title"><DatabaseBackup size={15} aria-hidden /> Database backups</h2></div></div>
    {error ? <div className="form-error">{error}</div> : !s ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div> : <>
      <div className="bill-tiles backup-tiles">
        <div className={`bill-tile static ${s.health.state === "ok" ? "" : "warn"}`}><span>Last good backup</span><strong>{when(s.health.lastGood)}</strong>
          <small>{s.health.state === "ok" ? "On time" : s.health.state === "failed" ? "Last one failed" : s.health.state === "late" ? "Late" : "Not set up"}</small></div>
        <div className={`bill-tile static ${s.health.copy === "ok" ? "" : "warn"}`}><span>Second location</span><strong>{s.health.copy === "ok" ? "Copied" : s.health.copy === "failed" ? "Failed" : "Not set up"}</strong>
          <small>{s.health.copy === "off" ? "Only on this computer" : "Checked against the checksum"}</small></div>
        <div className={`bill-tile static ${s.health.test === "ok" ? "" : "warn"}`}><span>Restore test</span><strong>{when(s.health.lastTest)}</strong>
          <small>{s.health.test === "ok" ? "Passed" : s.health.test === "failed" ? "Failed" : s.health.test === "due" ? "Overdue" : "Not run yet"}</small></div>
      </div>
      {s.health.problems.length ? <ul className="backup-problems" role="status">{s.health.problems.map((p) => <li key={p}><AlertTriangle size={13} aria-hidden /> {p}</li>)}</ul>
        : <p className="backup-fine" role="status"><CheckCircle2 size={13} aria-hidden /> Backups are on time, copied, and the last restore test passed.</p>}
      {!!s.runs.length && <div className="table-wrap"><table className="data-table">
        <caption className="sr-only">Recent backups and restore tests</caption>
        <thead><tr><th>Finished</th><th>What</th><th>Result</th><th>File</th><th className="num">Size</th><th className="num">Took</th></tr></thead>
        <tbody>{s.runs.map((r) => <tr key={r.id}>
          <td>{when(r.finishedAt)}</td>
          <td>{r.kind === "RESTORE_TEST" ? "Restore test" : "Backup"}</td>
          <td><span className={`status-pill ${r.ok && r.copyOk !== false ? "good" : "bad"}`}>{!r.ok ? "Failed" : r.copyOk === false ? "Not copied" : "OK"}</span>
            {r.detail && <small className="nms-sub">{r.detail}</small>}
            {r.kind === "RESTORE_TEST" && r.counts && <small className="nms-sub">{Object.entries(r.counts).filter(([k]) => !k.startsWith("_")).map(([k, v]) => `${k} ${v ?? "missing"}`).join(" · ")}</small>}</td>
          <td><code>{r.file ?? "—"}</code></td>
          <td className="num">{size(r.bytes)}</td>
          <td className="num">{minutes(r.startedAt, r.finishedAt)}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
  </section>;
}
