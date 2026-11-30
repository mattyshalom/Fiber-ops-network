"use client";

import { useEffect, useState } from "react";
import { FileDown, FileSpreadsheet, LoaderCircle } from "lucide-react";

/**
 * Management summary (docs/p13-operations-platform-plan.md T11): one month on one page across
 * customers, money, connection requests, network, incidents, field work and inventory, with the
 * same as PDF and Excel. Administrators and Accounts.
 */

type Figure = { label: string; value: number | null; unit?: "naira" | "count" | "percent" | "hours"; note?: string };
type Summary = { organization: string; month: string; sections: Array<{ key: string; title: string; figures: Figure[] }>; generatedAt: string };

const show = (f: Figure) => (f.value === null ? "—" : f.unit === "naira" ? `₦${f.value.toLocaleString("en-NG", { maximumFractionDigits: 0 })}` : f.unit === "percent" ? `${f.value} %` : f.unit === "hours" ? `${f.value} h` : f.value.toLocaleString("en-NG"));
const thisMonth = () => new Date().toISOString().slice(0, 7);
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

export function SummaryWorkspace({ canExportBilling }: { canExportBilling: boolean }) {
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let alive = true;
    setLoading(true); setError("");
    fetch(`/api/summary?month=${month}`, { credentials: "include" })
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error((d as { error?: string }).error ?? "Unable to load."); if (alive) setData(d as Summary); })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : "Unable to load."); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [month]);
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

  return <section className="summary-page" aria-label="Management summary">
    <div className="section-heading">
      <div><span className="eyebrow">MANAGEMENT</span><h1>Summary · {monthName(month)}</h1><p>Counted from the records: customers, money, requests, network, incidents, field work and inventory.</p></div>
      <div className="health-actions">
        <input className="text-input" type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Month" />
        <a className="soft-button" href={`/api/summary?month=${month}&format=pdf`}><FileDown size={14} /> PDF</a>
        <a className="soft-button" href={`/api/summary?month=${month}&format=xlsx`}><FileSpreadsheet size={14} /> Excel</a>
        {canExportBilling && <a className="soft-button" href={`/api/billing/export?from=${month}-01&to=${lastDay}`} title="Subscribers, payments and invoices of the month"><FileSpreadsheet size={14} /> Billing detail</a>}
      </div>
    </div>
    {error && <div className="form-error">{error}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div> : <div className={`summary-grid ${loading ? "loading" : ""}`}>
      {data.sections.map((s) => <section key={s.key} className="panel summary-card-block">
        <h2>{s.title}</h2>
        <dl>{s.figures.map((f) => <div key={f.label}><dt>{f.label}{f.note && <small>{f.note}</small>}</dt><dd>{show(f)}</dd></div>)}</dl>
      </section>)}
      {!data.sections.length && <div className="ops-empty">No modules with figures for this month.</div>}
    </div>}
  </section>;
}
