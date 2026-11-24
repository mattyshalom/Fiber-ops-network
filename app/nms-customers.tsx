"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Copy, Download, FileText, Link2, LoaderCircle, Search, UserRound, X } from "lucide-react";
import { formatRate, TotalChart } from "@/app/nms-bandwidth";

/**
 * Customer bandwidth use for staff (docs/p7-nms.md §23): every customer with
 * linked ports, and per customer their download / upload graph, figures, the
 * monthly statement, CSV, and private share links for the customer.
 */

type Customer = { id: string; accountRef: string; name: string; status: string };
type Port = { id: string; name: string; alias: string | null; speedMbps: number | null; operStatus: string; deviceName: string };
type Stats = { nowDownBps: number | null; nowUpBps: number | null; avgDownBps: number | null; avgUpBps: number | null; peakDownBps: number | null; peakUpBps: number | null; p95DownBps: number | null; p95UpBps: number | null; bytesDown: number; bytesUp: number; p95UtilPct: number | null };
type Row = { customer: Customer; ports: Port[]; capacityBps: number; stats: Stats };
type Usage = Row & { source: string; range: { label: string; hours: number; period: string | null }; points: Array<{ t: string; downBps: number; upBps: number }> };
type ShareLink = { id: string; label: string | null; createdAt: string; expiresAt: string; revokedAt: string | null; lastViewedAt: string | null; views: number; createdBy: { displayName: string } | null };

const volume = (b: number) => (b >= 1e12 ? `${(b / 1e12).toFixed(2)} TB` : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(0)} MB` : `${Math.round(b / 1e3)} kB`);
const speed = (bps: number) => (bps >= 1e9 ? `${bps / 1e9} Gb/s` : `${Math.round(bps / 1e6)} Mb/s`);
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}
const thisMonth = () => new Date().toISOString().slice(0, 7);
const lastMonth = () => { const d = new Date(); d.setDate(15); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); };

export function CustomersPanel({ canOperate, onClose, initialCustomerId = null }: { canOperate: boolean; onClose: () => void; initialCustomerId?: string | null }) {
  const [hours, setHours] = useState(24);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(initialCustomerId);
  useEffect(() => {
    let cancelled = false;
    api<{ customers: Row[] }>(`/api/nms/customers/usage?hours=${hours}`).then((d) => { if (!cancelled) setRows(d.customers); }).catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [hours]);
  useEffect(() => { setOpen(initialCustomerId); }, [initialCustomerId]);

  if (open) return <CustomerUsageView customerId={open} canOperate={canOperate} onBack={() => setOpen(null)} onClose={onClose} />;
  const q = filter.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !q || `${r.customer.accountRef} ${r.customer.name}`.toLowerCase().includes(q));
  return <section className="panel ops-panel nms-bw" aria-label="Customer usage">
    <div className="ops-panel-heading">
      <div><span className="eyebrow">CUSTOMERS · BANDWIDTH USE</span><h2>Customer usage</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
    <div className="nms-report-controls">
      <div className="nms-range" role="group" aria-label="Period">
        {[[24, "24 h"], [168, "7 days"], [720, "30 days"]].map(([h, l]) => <button type="button" key={h} className={`nms-chip ${hours === h ? "active" : ""}`} aria-pressed={hours === h} onClick={() => setHours(Number(h))}>{l}</button>)}
      </div>
      <label className="nms-search"><Search size={13} aria-hidden /><input className="text-input" placeholder="Find a customer" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find a customer" /></label>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!rows && !error ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading customers…</div>
      : rows && !rows.length ? <div className="ops-empty">No customers are linked to ports yet. Open a device, and in its interfaces table choose the customer each port serves.</div>
      : <div className="table-wrap"><table className="data-table nms-bw-table">
        <thead><tr><th>Customer</th><th>Ports</th><th className="num">Speed</th><th className="num">Now ↓ / ↑</th><th className="num">95th percentile ↓</th><th className="num">Downloaded / uploaded</th></tr></thead>
        <tbody>{shown.map((r) => <tr key={r.customer.id}>
          <td><button type="button" className="text-action" onClick={() => setOpen(r.customer.id)}>{r.customer.accountRef} · {r.customer.name}</button></td>
          <td>{r.ports.map((p) => <small key={p.id} className="nms-sub">{p.deviceName} · {p.name}{p.operStatus !== "up" ? " (down)" : ""}</small>)}</td>
          <td className="num">{r.capacityBps ? speed(r.capacityBps) : "—"}</td>
          <td className="num">{formatRate(r.stats.nowDownBps)} / {formatRate(r.stats.nowUpBps)}</td>
          <td className="num">{formatRate(r.stats.p95DownBps)}{r.stats.p95UtilPct !== null && <small className="nms-sub">{r.stats.p95UtilPct} % of speed</small>}</td>
          <td className="num">{volume(r.stats.bytesDown)} / {volume(r.stats.bytesUp)}</td>
        </tr>)}</tbody>
      </table></div>}
    <p className="nms-hint">Download is what we send to the customer (out of our port), upload what they send to us.</p>
  </section>;
}

function CustomerUsageView({ customerId, canOperate, onBack, onClose }: { customerId: string; canOperate: boolean; onBack: () => void; onClose: () => void }) {
  const [range, setRange] = useState<{ hours?: number; period?: string }>({ hours: 24 });
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState("");
  const query = range.period ? `period=${range.period}` : `hours=${range.hours}`;
  useEffect(() => {
    let cancelled = false;
    setUsage(null); setError("");
    api<Usage>(`/api/nms/customers/${customerId}/usage?${query}`).then((d) => { if (!cancelled) setUsage(d); }).catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [customerId, query]);
  const s = usage?.stats;
  return <section className="panel ops-panel nms-bw" aria-label="Customer usage">
    <div className="ops-panel-heading">
      <div className="nms-cust-title"><button type="button" className="icon-button small" aria-label="Back to all customers" onClick={onBack}><ArrowLeft size={14} /></button>
        <div><span className="eyebrow">CUSTOMER USAGE</span><h2>{usage ? `${usage.customer.accountRef} · ${usage.customer.name}` : "…"}</h2></div></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
    <div className="nms-report-controls">
      <div className="nms-range" role="group" aria-label="Period">
        {[[24, "24 h"], [168, "7 days"], [720, "30 days"], [8760, "12 months"]].map(([h, l]) => <button type="button" key={h} className={`nms-chip ${range.hours === h ? "active" : ""}`} aria-pressed={range.hours === h} onClick={() => setRange({ hours: Number(h) })}>{l}</button>)}
        <button type="button" className={`nms-chip ${range.period === thisMonth() ? "active" : ""}`} onClick={() => setRange({ period: thisMonth() })}>This month</button>
        <button type="button" className={`nms-chip ${range.period === lastMonth() ? "active" : ""}`} onClick={() => setRange({ period: lastMonth() })}>Last month</button>
      </div>
      <div className="nms-cust-actions">
        <a className="soft-button" href={`/nms/customer-report/${customerId}?period=${range.period ?? lastMonth()}`} target="_blank" rel="noopener"><FileText size={14} /> Monthly statement</a>
        <a className="soft-button" href={`/api/nms/customers/${customerId}/usage?${query}&format=csv`} download><Download size={14} /> CSV</a>
      </div>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!usage && !error ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading usage…</div> : usage && s && <>
      <div className="nms-bw-section">
        <dl className="nms-bw-figures">
          <div><dt>Download now</dt><dd>{formatRate(s.nowDownBps)}</dd></div>
          <div><dt>Download 95th percentile</dt><dd>{formatRate(s.p95DownBps)}</dd></div>
          <div><dt>Download highest</dt><dd>{formatRate(s.peakDownBps)}</dd></div>
          <div><dt>Upload now</dt><dd>{formatRate(s.nowUpBps)}</dd></div>
          <div><dt>Upload 95th percentile</dt><dd>{formatRate(s.p95UpBps)}</dd></div>
          <div><dt>Downloaded / uploaded</dt><dd>{volume(s.bytesDown)} / {volume(s.bytesUp)}</dd></div>
          {usage.capacityBps > 0 && <div><dt>Speed</dt><dd>{speed(usage.capacityBps)}{s.p95UtilPct !== null ? ` · ${s.p95UtilPct} %` : ""}</dd></div>}
        </dl>
        {usage.points.length < 2 ? <p className="nms-hint">Not enough readings in this period yet. Graphs fill a few minutes after the port is linked.</p>
          : <TotalChart points={usage.points.map((p) => ({ t: p.t, inBps: p.downBps, outBps: p.upBps }))} labels={["Download", "Upload"]} />}
        <p className="nms-hint">{usage.ports.map((p) => `${p.deviceName} · ${p.name}${p.alias ? ` (${p.alias})` : ""}`).join(", ")} · {usage.source === "RAW" ? "5-minute averages" : usage.source === "HOUR" ? "hourly averages" : "daily averages"}.</p>
      </div>
      {canOperate && <ShareLinks customerId={customerId} />}
    </>}
  </section>;
}

function ShareLinks({ customerId }: { customerId: string }) {
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [days, setDays] = useState(30);
  const [label, setLabel] = useState("");
  const [created, setCreated] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api<ShareLink[]>(`/api/nms/customers/${customerId}/links`).then(setLinks).catch((e) => setError(e.message)), [customerId]);
  useEffect(() => { void load(); }, [load]);
  const create = async () => {
    setBusy(true); setError(""); setCopied(false);
    try { const r = await api<{ url: string; expiresAt: string }>(`/api/nms/customers/${customerId}/links`, { method: "POST", body: JSON.stringify({ days, ...(label.trim() ? { label: label.trim() } : {}) }) }); setCreated(r); setLabel(""); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to create the link."); } finally { setBusy(false); }
  };
  const copy = async () => {
    if (!created) return;
    try { await navigator.clipboard.writeText(created.url); setCopied(true); } catch { urlRef.current?.select(); }
  };
  const revoke = async (id: string) => {
    if (!window.confirm("Withdraw this link? The customer will no longer be able to open it.")) return;
    try { await api(`/api/nms/customer-links/${id}`, { method: "DELETE" }); await load(); } catch (e) { setError(e instanceof Error ? e.message : "Unable to withdraw the link."); }
  };
  const now = Date.now();
  return <div className="nms-bw-section">
    <h3><Link2 size={13} aria-hidden /> Share with the customer</h3>
    <p className="nms-hint">A private link opens a read-only page with this customer&apos;s own usage (no login, no device names or addresses). It stops working when it expires or when you withdraw it.</p>
    <div className="nms-cust-share">
      <label><span className="field-label">Valid for</span><select className="select-input compact" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 30, 90, 365].map((d) => <option key={d} value={d}>{d === 365 ? "1 year" : `${d} days`}</option>)}</select></label>
      <label className="nms-cust-label"><span className="field-label">Note (optional)</span><input className="text-input" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. sent to the IT manager by e-mail" /></label>
      <button type="button" className="primary-button" disabled={busy} onClick={() => void create()}>{busy ? <LoaderCircle size={14} className="spin" /> : <Link2 size={14} />} Create link</button>
    </div>
    {created && <div className="nms-cust-created" role="status">
      <strong>Copy this link now: it is not shown again.</strong>
      <div><input ref={urlRef} className="text-input nms-mono" readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
        <button type="button" className="soft-button" onClick={() => void copy()}><Copy size={14} /> {copied ? "Copied" : "Copy"}</button></div>
      <small className="nms-sub">Works until {new Date(created.expiresAt).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}.</small>
    </div>}
    {error && <div className="form-error" role="alert">{error}</div>}
    {links && links.length > 0 && <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Link</th><th>Created</th><th>Expires</th><th className="num">Opened</th><th>State</th><th /></tr></thead>
      <tbody>{links.map((l) => {
        const state = l.revokedAt ? "Withdrawn" : new Date(l.expiresAt).getTime() <= now ? "Expired" : "Active";
        return <tr key={l.id}>
          <td>{l.label ?? <span className="nms-sub">—</span>}</td>
          <td>{new Date(l.createdAt).toLocaleDateString()}{l.createdBy && <small className="nms-sub">{l.createdBy.displayName}</small>}</td>
          <td>{new Date(l.expiresAt).toLocaleDateString()}</td>
          <td className="num">{l.views}{l.lastViewedAt && <small className="nms-sub">last {new Date(l.lastViewedAt).toLocaleDateString()}</small>}</td>
          <td><span className={`kpi-chip ${state === "Active" ? "signed" : ""}`}>{state}</span></td>
          <td>{state === "Active" && <button type="button" className="text-action" onClick={() => void revoke(l.id)}>Withdraw</button>}</td>
        </tr>;
      })}</tbody>
    </table></div>}
  </div>;
}

/** Choose the customer a port serves (device page, interfaces table), or an ONT serves (`patchUrl`). */
export function PortCustomerPicker({ portId, customer, canOperate, onChanged, patchUrl }: { portId: string; customer: { id: string; accountRef: string; name: string | null } | null; canOperate: boolean; onChanged: () => Promise<unknown>; patchUrl?: string }) {
  const [editing, setEditing] = useState(false);
  const [q, setQ] = useState("");
  // null = still searching; [] = searched, nothing found.
  const [found, setFound] = useState<Customer[] | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [newRef, setNewRef] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!editing) return;
    setFound(null);
    const timer = setTimeout(() => { api<Customer[]>(`/api/nms/customers/search?q=${encodeURIComponent(q.trim())}`).then(setFound).catch(() => setFound([])); }, q ? 200 : 0);
    return () => clearTimeout(timer);
  }, [q, editing]);
  const close = () => { setEditing(false); setAdding(false); setQ(""); setError(""); };
  const save = async (customerId: string | null) => {
    setError(""); setBusy(true);
    try { await api(patchUrl ?? `/api/nms/interfaces/${portId}`, { method: "PATCH", body: JSON.stringify({ customerId }) }); close(); await onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Unable to link the customer."); }
    finally { setBusy(false); }
  };
  const startAdding = () => {
    const typed = q.trim();
    // Text with a digit looks like an account number; otherwise it is probably the name.
    if (/\d/.test(typed)) { setNewRef(typed); setNewName(""); } else { setNewRef(""); setNewName(typed); }
    setError(""); setAdding(true);
  };
  const addAndLink = async (event: FormEvent) => {
    event.preventDefault();
    if (!newRef.trim() || !newName.trim()) { setError("Enter the account number and the name."); return; }
    setError(""); setBusy(true);
    try {
      const created = await api<Customer>("/api/customers", { method: "POST", body: JSON.stringify({ accountRef: newRef.trim(), name: newName.trim() }) });
      await save(created.id);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to add the customer."); setBusy(false); }
  };
  if (!editing) return <span className="nms-port-customer">
    {customer ? <><UserRound size={11} aria-hidden /> <span title={customer.name ?? undefined}>{customer.accountRef}</span></> : <span className="nms-sub">—</span>}
    {canOperate && <button type="button" className="text-action" onClick={() => setEditing(true)}>{customer ? "Change" : "Link"}</button>}
  </span>;
  if (adding) return <form className="nms-port-customer editing" onSubmit={(e) => void addAndLink(e)} onKeyDown={(e) => { if (e.key === "Escape") setAdding(false); }}>
    <strong className="nms-port-customer-title">New customer for this port</strong>
    <input className="text-input" autoFocus={!newRef} placeholder="Account number" value={newRef} onChange={(e) => setNewRef(e.target.value)} aria-label="Account number" maxLength={60} />
    <input className="text-input" autoFocus={!!newRef} placeholder="Customer name" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="Customer name" maxLength={160} />
    <span className="nms-port-customer-actions">
      <button type="submit" className="soft-button" disabled={busy}>{busy ? <LoaderCircle size={11} className="spin" aria-hidden /> : <Link2 size={11} aria-hidden />} Add and link</button>
      <button type="button" className="text-action" onClick={() => { setAdding(false); setError(""); }}>Back</button>
    </span>
    {error && <small className="form-error">{error}</small>}
  </form>;
  return <span className="nms-port-customer editing">
    <input className="text-input" autoFocus placeholder="Search account or name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find the customer this port serves" onKeyDown={(e) => { if (e.key === "Escape") close(); }} />
    <div className="nms-port-customer-list" role="listbox" aria-label="Customers">
      {found === null ? <p className="nms-port-customer-note"><LoaderCircle size={11} className="spin" aria-hidden /> Searching…</p>
        : found.length ? <ul>{found.map((c) => <li key={c.id}><button type="button" role="option" aria-selected={customer?.id === c.id} disabled={busy} onClick={() => void save(c.id)}><strong>{c.accountRef}</strong> · {c.name}</button></li>)}</ul>
        : <p className="nms-port-customer-note">{q.trim() ? <>No customer matches “{q.trim()}”.</> : "No customers yet."}</p>}
      <button type="button" className="nms-port-customer-add" onClick={startAdding}><UserRound size={11} aria-hidden /> Add new customer{q.trim() ? ` “${q.trim()}”` : ""}</button>
    </div>
    <span className="nms-port-customer-actions">
      {customer && <button type="button" className="text-action" onClick={() => void save(null)}>Unlink</button>}
      <button type="button" className="text-action" onClick={close}>Cancel</button>
    </span>
    {error && <small className="form-error">{error}</small>}
  </span>;
}
