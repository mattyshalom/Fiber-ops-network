"use client";

import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Globe, LoaderCircle, Pencil, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";

/**
 * IP address management (docs/p13-operations-platform-plan.md T6): prefixes with how full they
 * are, recorded addresses, VLANs, problems, and search across everything the app knows (records,
 * subscriptions' static IPs, PPPoE sessions, routers' interfaces and ARP, MikroTik DHCP leases), and the
 * routers' own address pools (MikroTik, over REST). Records only.
 */

type Customer = { id: string; accountRef: string; name: string };
type PrefixRow = { id: string; cidr: string; use: string; description: string | null; siteAssetId: string | null; vlanId: string | null; gateway: string | null; asn: number | null; announced: boolean;
  family: number; length: number; class: string; depth: number; used: number; usable: number | null; usableText: string; utilization: number | null; pool: boolean };
type Vlan = { id: string; vid: number; name: string; description: string | null; siteAssetId: string | null; prefixes: number; seenOn: string[] };
type Assignment = { id: string; address: string; kind: string; description: string | null; updatedAt: string; customer: Customer | null; device: { id: string; name: string } | null };
type Problem = { kind: string; severity: "error" | "warning"; address?: string; cidr?: string; message: string };
type Data = {
  uses: string[]; prefixes: PrefixRow[]; vlans: Vlan[]; vlanSuggestions: Array<{ vid: number; seenOn: string[] }>; assignments: Assignment[]; problems: Problem[];
  suggestions: Array<{ cidr: string; class: string; seenOn: string[] }>; counts: { addresses: number; bySource: Record<string, number> };
  devices: Array<{ id: string; name: string; lastRead: string | null; dhcp: boolean; lastDhcpRead: string | null }>; pops: Array<{ id: string; code: string; name: string }>;
  pools: RouterPool[];
};
type RouterPool = { id: string; name: string; ranges: string; size: number; used: number; nextPool: string | null; seenAt: string; utilization: number | null; device: { id: string; name: string }; prefix: { cidr: string; use: string } | null };
type Found = { address: string; source: string; holder: string; kind?: string; mac?: string | null; at?: string | null; online?: boolean; customer?: Customer | null };

const USE_LABEL: Record<string, string> = {
  INFRASTRUCTURE: "Infrastructure", MANAGEMENT: "Management", LOOPBACK: "Loopbacks", TRANSIT: "Transit / upstream", CUSTOMER_STATIC: "Customer static",
  PPPOE_POOL: "PPPoE pool", DHCP_POOL: "DHCP pool", CGNAT_POOL: "CGNAT pool", PUBLIC_BLOCK: "Public block", OTHER: "Other",
};
const SOURCE_LABEL: Record<string, string> = { ASSIGNMENT: "Recorded", SUBSCRIPTION: "Subscription static IP", SESSION: "PPPoE session", INTERFACE: "Router interface", ARP: "ARP table", DHCP: "DHCP lease" };
const CLASS_LABEL: Record<string, string> = { PUBLIC: "public", PRIVATE: "private", CGNAT: "CGNAT", LOOPBACK: "loopback", LINK_LOCAL: "link-local", MULTICAST: "multicast", DOCUMENTATION: "documentation", UNIQUE_LOCAL: "unique local" };
const when = (iso: string | null | undefined) => (!iso ? "never" : iso.startsWith("2000-") ? "reading now…" : new Date(iso).toLocaleString());

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { credentials: "include", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string }).error ?? "Request failed.");
  return d as T;
}

export function IpamPanel({ canOperate, onClose }: { canOperate: boolean; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<"prefixes" | "addresses" | "pools" | "vlans" | "problems">("prefixes");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setData(await call<Data>("/api/nms/ipam")); setError(""); } catch (e) { setError(e instanceof Error ? e.message : "Unable to load."); } }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (body: Record<string, unknown>, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return false;
    setBusy(true); setError("");
    try { await call("/api/nms/ipam", { method: "POST", body: JSON.stringify(body) }); await load(); return true; }
    catch (e) { setError(e instanceof Error ? e.message : "That did not work."); return false; }
    finally { setBusy(false); }
  };
  const errors = data?.problems.filter((p) => p.severity === "error").length ?? 0;

  return <section className="panel ops-panel nms-bw nms-ipam" aria-label="IP addresses">
    <div className="ops-panel-heading">
      <div><span className="eyebrow"><Globe size={11} aria-hidden /> IPAM</span><h2>IP addresses</h2></div>
      <button type="button" className="icon-button small" aria-label="Close" onClick={onClose}><X size={14} /></button>
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!data ? <div className="ops-loading"><LoaderCircle size={14} className="spin" /> Loading…</div> : <>
      <div className="nms-ipam-summary">
        <span><strong>{data.prefixes.length}</strong> prefixes</span>
        <span><strong>{data.counts.addresses}</strong> addresses in use</span>
        <span className="nms-sub">{Object.entries(data.counts.bySource).filter(([, n]) => n).map(([s, n]) => `${n} ${SOURCE_LABEL[s].toLowerCase()}`).join(" · ") || "Nothing read yet"}</span>
        {canOperate && <button type="button" className="soft-button" disabled={busy} title={data.devices.map((d) => `${d.name}: read ${when(d.lastRead)}${d.dhcp ? `; DHCP ${when(d.lastDhcpRead)}` : ""}`).join("\n")} onClick={() => void act({ action: "read-now" })}><RefreshCw size={12} /> Read routers now</button>}
      </div>
      <div className="nms-tabs" role="tablist">
        {([["prefixes", `Prefixes (${data.prefixes.length})`], ["addresses", "Addresses"], ["pools", `Router pools (${data.pools.length})`], ["vlans", `VLANs (${data.vlans.length})`], ["problems", `Problems (${data.problems.length})`]] as const).map(([k, label]) =>
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`nms-chip ${tab === k ? "active" : ""} ${k === "problems" && errors ? "nms-chip-bad" : ""}`} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {tab === "prefixes" && <Prefixes data={data} canOperate={canOperate} busy={busy} act={act} />}
      {tab === "addresses" && <Addresses data={data} canOperate={canOperate} busy={busy} act={act} />}
      {tab === "pools" && <RouterPools data={data} />}
      {tab === "vlans" && <Vlans data={data} canOperate={canOperate} busy={busy} act={act} />}
      {tab === "problems" && <Problems problems={data.problems} />}
    </>}
  </section>;
}

type ActProps = { data: Data; canOperate: boolean; busy: boolean; act: (body: Record<string, unknown>, confirmText?: string) => Promise<boolean> };

function guessUse(cls: string) { return cls === "CGNAT" ? "CGNAT_POOL" : cls === "PUBLIC" ? "PUBLIC_BLOCK" : "INFRASTRUCTURE"; }

function Prefixes({ data, canOperate, busy, act }: ActProps) {
  const blank = { cidr: "", use: "INFRASTRUCTURE", description: "", siteAssetId: "", vlanId: "", gateway: "", asn: "", announced: false };
  const [form, setForm] = useState<typeof blank & { id?: string } | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return;
    const body = { use: form.use, description: form.description || null, siteAssetId: form.siteAssetId || null, vlanId: form.vlanId || null, gateway: form.gateway || null, asn: form.asn ? Number(form.asn) : null, announced: form.announced };
    if (await act(form.id ? { action: "prefix-update", id: form.id, ...body } : { action: "prefix-create", cidr: form.cidr, ...body })) setForm(null);
  };
  const pop = (id: string | null) => data.pops.find((p) => p.id === id);
  const vlan = (id: string | null) => data.vlans.find((v) => v.id === id);
  return <div className="nms-ipam-tab">
    {canOperate && !form && <button type="button" className="primary-button nms-ipam-add" onClick={() => setForm(blank)}><Plus size={13} /> Add prefix</button>}
    {form && <form className="nms-ipam-form" onSubmit={(e) => void save(e)}>
      <label><span className="field-label">Network</span><input className="text-input" value={form.cidr} disabled={!!form.id} placeholder="10.20.0.0/16 or 2001:db8::/32" onChange={(e) => setForm({ ...form, cidr: e.target.value })} required /></label>
      <label><span className="field-label">Used for</span><select className="select-input" value={form.use} onChange={(e) => setForm({ ...form, use: e.target.value })}>{data.uses.map((u) => <option key={u} value={u}>{USE_LABEL[u] ?? u}</option>)}</select></label>
      <label><span className="field-label">PoP</span><select className="select-input" value={form.siteAssetId} onChange={(e) => setForm({ ...form, siteAssetId: e.target.value })}><option value="">—</option>{data.pops.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
      <label><span className="field-label">VLAN</span><select className="select-input" value={form.vlanId} onChange={(e) => setForm({ ...form, vlanId: e.target.value })}><option value="">—</option>{data.vlans.map((v) => <option key={v.id} value={v.id}>{v.vid} · {v.name}</option>)}</select></label>
      <label><span className="field-label">Gateway</span><input className="text-input" value={form.gateway} onChange={(e) => setForm({ ...form, gateway: e.target.value })} placeholder="10.20.0.1" /></label>
      <label><span className="field-label">ASN</span><input className="text-input" inputMode="numeric" value={form.asn} onChange={(e) => setForm({ ...form, asn: e.target.value.replace(/\D/g, "") })} placeholder="e.g. 37000" /></label>
      <label className="nms-check"><input type="checkbox" checked={form.announced} onChange={(e) => setForm({ ...form, announced: e.target.checked })} /> Announced (BGP)</label>
      <label className="nms-ipam-wide"><span className="field-label">Description</span><input className="text-input" value={form.description} maxLength={200} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
      <div className="nms-form-actions"><button type="submit" className="primary-button" disabled={busy}>{form.id ? "Save" : "Add"}</button><button type="button" className="soft-button" onClick={() => setForm(null)}>Cancel</button></div>
    </form>}
    {!data.prefixes.length ? <p className="nms-hint">No prefixes yet. Add the networks you use (management, PPPoE pools, public blocks…), or add the ones the routers report below.</p>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Network</th><th>Used for</th><th>Where</th><th>In use</th><th>Description</th>{canOperate && <th />}</tr></thead>
        <tbody>{data.prefixes.map((p) => <tr key={p.id}>
          <td><span style={{ paddingLeft: `${p.depth * 14}px` }}><code>{p.cidr}</code></span><small className="nms-sub" style={{ paddingLeft: `${p.depth * 14}px` }}>{CLASS_LABEL[p.class] ?? p.class}{p.gateway ? ` · gw ${p.gateway}` : ""}{p.asn ? ` · AS${p.asn}${p.announced ? " announced" : ""}` : p.announced ? " · announced" : ""}</small></td>
          <td>{USE_LABEL[p.use] ?? p.use}</td>
          <td>{pop(p.siteAssetId)?.code ?? "—"}{vlan(p.vlanId) && <small className="nms-sub">VLAN {vlan(p.vlanId)!.vid}</small>}</td>
          <td className="nms-ipam-use">{p.utilization !== null ? <><span className="nms-ipam-bar"><span style={{ width: `${Math.min(100, p.utilization)}%` }} className={p.utilization >= 90 ? "bad" : p.utilization >= 75 ? "warn" : ""} /></span><small>{p.used} / {p.usableText} · {p.utilization} %</small></> : <small>{p.used} in use</small>}</td>
          <td>{p.description ?? ""}</td>
          {canOperate && <td className="nms-ipam-actions">
            <button type="button" className="icon-button small" aria-label={`Edit ${p.cidr}`} onClick={() => setForm({ id: p.id, cidr: p.cidr, use: p.use, description: p.description ?? "", siteAssetId: p.siteAssetId ?? "", vlanId: p.vlanId ?? "", gateway: p.gateway ?? "", asn: p.asn ? String(p.asn) : "", announced: p.announced })}><Pencil size={12} /></button>
            <button type="button" className="icon-button small" aria-label={`Delete ${p.cidr}`} disabled={busy} onClick={() => void act({ action: "prefix-delete", id: p.id }, `Delete ${p.cidr}? Addresses in it are not touched.`)}><Trash2 size={12} /></button>
          </td>}
        </tr>)}</tbody>
      </table></div>}
    {data.suggestions.length > 0 && <div className="nms-ipam-suggest">
      <span className="field-label">Seen on routers, not recorded</span>
      <ul>{data.suggestions.map((s) => <li key={s.cidr}><code>{s.cidr}</code> <span className="nms-sub">{CLASS_LABEL[s.class] ?? s.class} · {s.seenOn.join("; ")}</span>
        {canOperate && <button type="button" className="text-action" onClick={() => setForm({ ...blank, cidr: s.cidr, use: guessUse(s.class), description: `Seen on ${s.seenOn[0]}` })}><Plus size={11} /> Add</button>}</li>)}</ul>
    </div>}
  </div>;
}

function CustomerSearch({ value, onChange }: { value: Customer | null; onChange: (c: Customer | null) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Customer[]>([]);
  useEffect(() => {
    if (!q.trim()) { setFound([]); return; }
    const t = setTimeout(() => { call<Customer[]>(`/api/nms/customers/search?q=${encodeURIComponent(q.trim())}`).then(setFound).catch(() => setFound([])); }, 200);
    return () => clearTimeout(t);
  }, [q]);
  if (value) return <span className="nms-ipam-picked">{value.accountRef} · {value.name} <button type="button" className="icon-button small" aria-label="Clear customer" onClick={() => onChange(null)}><X size={11} /></button></span>;
  return <span className="nms-ipam-cust">
    <input className="text-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search account or name" />
    {found.length > 0 && <ul className="nms-ipam-cust-list">{found.slice(0, 8).map((c) => <li key={c.id}><button type="button" onClick={() => { onChange(c); setQ(""); }}><strong>{c.accountRef}</strong> · {c.name}</button></li>)}</ul>}
  </span>;
}

function Addresses({ data, canOperate, busy, act }: ActProps) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ within: string[]; results: Found[]; truncated: boolean } | null>(null);
  const [searching, setSearching] = useState(false);
  const [form, setForm] = useState<{ address: string; kind: string; customer: Customer | null; deviceId: string; description: string } | null>(null);
  const find = async (e?: FormEvent) => {
    e?.preventDefault(); if (!q.trim()) { setFound(null); return; }
    setSearching(true);
    try { setFound(await call(`/api/nms/ipam?q=${encodeURIComponent(q.trim())}`)); } catch { setFound({ within: [], results: [], truncated: false }); } finally { setSearching(false); }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return;
    if (await act({ action: "assign", address: form.address, kind: form.kind, customerId: form.customer?.id ?? null, deviceId: form.deviceId || null, description: form.description || null })) { setForm(null); if (q) void find(); }
  };
  return <div className="nms-ipam-tab">
    <form className="nms-ipam-search" onSubmit={(e) => void find(e)}>
      <label className="nms-search"><Search size={13} aria-hidden /><input className="text-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="An address (10.20.0.5), a network (10.20.0.0/24), a customer, a MAC…" aria-label="Search addresses" /></label>
      <button type="submit" className="soft-button" disabled={searching}>{searching ? <LoaderCircle size={12} className="spin" /> : <Search size={12} />} Find</button>
      {canOperate && !form && <button type="button" className="primary-button" onClick={() => setForm({ address: /^[\d.:a-f]+$/i.test(q.trim()) ? q.trim() : "", kind: "STATIC", customer: null, deviceId: "", description: "" })}><Plus size={13} /> Record an address</button>}
    </form>
    {form && <form className="nms-ipam-form" onSubmit={(e) => void save(e)}>
      <label><span className="field-label">Address</span><input className="text-input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="102.89.0.10" required /></label>
      <label><span className="field-label">Kind</span><select className="select-input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="STATIC">In use (static)</option><option value="RESERVED">Reserved (keep free)</option><option value="GATEWAY">Gateway</option></select></label>
      <label><span className="field-label">Customer</span><CustomerSearch value={form.customer} onChange={(customer) => setForm({ ...form, customer })} /></label>
      <label><span className="field-label">Device</span><select className="select-input" value={form.deviceId} onChange={(e) => setForm({ ...form, deviceId: e.target.value })}><option value="">—</option>{data.devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label className="nms-ipam-wide"><span className="field-label">Note</span><input className="text-input" value={form.description} maxLength={200} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="e.g. CCTV at the PoP" /></label>
      <div className="nms-form-actions"><button type="submit" className="primary-button" disabled={busy}>Save</button><button type="button" className="soft-button" onClick={() => setForm(null)}>Cancel</button></div>
    </form>}
    {found && <div className="nms-ipam-found">
      {found.within.length > 0 && <p className="nms-hint">Inside {found.within.join(" › ")}</p>}
      {!found.results.length ? <p className="nms-hint">Nothing known about “{q}”. {/^[\d.:a-f]+$/i.test(q.trim()) ? "It looks free." : ""}</p>
        : <div className="table-wrap"><table className="data-table">
          <thead><tr><th>Address</th><th>Known from</th><th>Who / what</th><th>MAC</th><th>Seen</th></tr></thead>
          <tbody>{found.results.map((r, i) => <tr key={`${r.address}-${r.source}-${i}`}>
            <td><code>{r.address}</code></td><td>{SOURCE_LABEL[r.source] ?? r.source}{r.kind ? ` · ${r.kind.toLowerCase()}` : ""}{r.source === "SESSION" ? (r.online ? " · online" : " · ended") : ""}</td>
            <td>{r.holder}</td><td>{r.mac ?? ""}</td><td>{r.at ? new Date(r.at).toLocaleString() : ""}</td>
          </tr>)}</tbody>
        </table></div>}
      {found.truncated && <p className="nms-hint">Only the first 500 are shown; narrow the search.</p>}
    </div>}
    <span className="field-label nms-ipam-sub">Recorded addresses ({data.assignments.length})</span>
    {!data.assignments.length ? <p className="nms-hint">Addresses set aside by hand (a customer&apos;s static address, a gateway, a reserved address). Static IPs on subscriptions and PPPoE session addresses are already known and need no record.</p>
      : <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Address</th><th>Kind</th><th>For</th><th>Note</th>{canOperate && <th />}</tr></thead>
        <tbody>{data.assignments.map((a) => <tr key={a.id}>
          <td><code>{a.address}</code></td><td>{a.kind.toLowerCase()}</td><td>{a.customer ? `${a.customer.accountRef} · ${a.customer.name}` : a.device?.name ?? "—"}</td><td>{a.description ?? ""}</td>
          {canOperate && <td><button type="button" className="text-action" disabled={busy} onClick={() => void act({ action: "unassign", id: a.id }, `Release ${a.address}?`)}>Release</button></td>}
        </tr>)}</tbody>
      </table></div>}
  </div>;
}

function Vlans({ data, canOperate, busy, act }: ActProps) {
  const blank = { vid: "", name: "", description: "", siteAssetId: "" };
  const [form, setForm] = useState<typeof blank & { id?: string } | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault(); if (!form) return;
    const body = { vid: Number(form.vid), name: form.name, description: form.description || null, siteAssetId: form.siteAssetId || null };
    if (await act(form.id ? { action: "vlan-update", id: form.id, ...body } : { action: "vlan-create", ...body })) setForm(null);
  };
  return <div className="nms-ipam-tab">
    {canOperate && !form && <button type="button" className="primary-button nms-ipam-add" onClick={() => setForm(blank)}><Plus size={13} /> Add VLAN</button>}
    {form && <form className="nms-ipam-form" onSubmit={(e) => void save(e)}>
      <label><span className="field-label">VLAN ID</span><input className="text-input" inputMode="numeric" value={form.vid} onChange={(e) => setForm({ ...form, vid: e.target.value.replace(/\D/g, "") })} required /></label>
      <label><span className="field-label">Name</span><input className="text-input" value={form.name} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="PPPoE customers" required /></label>
      <label><span className="field-label">PoP</span><select className="select-input" value={form.siteAssetId} onChange={(e) => setForm({ ...form, siteAssetId: e.target.value })}><option value="">All / not tied to one</option>{data.pops.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
      <label className="nms-ipam-wide"><span className="field-label">Description</span><input className="text-input" value={form.description} maxLength={200} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
      <div className="nms-form-actions"><button type="submit" className="primary-button" disabled={busy}>{form.id ? "Save" : "Add"}</button><button type="button" className="soft-button" onClick={() => setForm(null)}>Cancel</button></div>
    </form>}
    {!data.vlans.length ? <p className="nms-hint">No VLANs recorded yet.</p> : <div className="table-wrap"><table className="data-table">
      <thead><tr><th>VLAN</th><th>Name</th><th>PoP</th><th>Prefixes</th><th>Seen on</th>{canOperate && <th />}</tr></thead>
      <tbody>{data.vlans.map((v) => <tr key={v.id}>
        <td><strong>{v.vid}</strong></td><td>{v.name}{v.description && <small className="nms-sub">{v.description}</small>}</td>
        <td>{data.pops.find((p) => p.id === v.siteAssetId)?.code ?? "—"}</td><td>{v.prefixes}</td><td>{v.seenOn.length ? v.seenOn.map((s) => <small key={s} className="nms-sub">{s}</small>) : <span className="nms-sub">not seen on a device</span>}</td>
        {canOperate && <td className="nms-ipam-actions">
          <button type="button" className="icon-button small" aria-label={`Edit VLAN ${v.vid}`} onClick={() => setForm({ id: v.id, vid: String(v.vid), name: v.name, description: v.description ?? "", siteAssetId: v.siteAssetId ?? "" })}><Pencil size={12} /></button>
          <button type="button" className="icon-button small" aria-label={`Delete VLAN ${v.vid}`} disabled={busy} onClick={() => void act({ action: "vlan-delete", id: v.id }, `Delete VLAN ${v.vid}?`)}><Trash2 size={12} /></button>
        </td>}
      </tr>)}</tbody>
    </table></div>}
    {data.vlanSuggestions.length > 0 && <div className="nms-ipam-suggest"><span className="field-label">Seen on devices, not recorded</span>
      <ul>{data.vlanSuggestions.map((s) => <li key={s.vid}><strong>VLAN {s.vid}</strong> <span className="nms-sub">{s.seenOn.join("; ")}</span>
        {canOperate && <button type="button" className="text-action" onClick={() => setForm({ ...blank, vid: String(s.vid), name: `VLAN ${s.vid}`, description: `Seen on ${s.seenOn[0]}` })}><Plus size={11} /> Add</button>}</li>)}</ul></div>}
  </div>;
}

/** The routers' own address pools (MikroTik /ip/pool over REST): how full, and the recorded prefix holding each. */
function RouterPools({ data }: { data: Data }) {
  const withRest = data.devices.filter((d) => d.dhcp);
  if (!data.pools.length) return <p className="nms-hint">{withRest.length
    ? `No pools read yet from ${withRest.map((d) => d.name).join(", ")}. They are read every 15 minutes (or press Read routers now).`
    : "Pools and DHCP leases are read from MikroTik routers over the REST API, with the read-only login saved for configuration backups (Config backups → Add login → REST API). No router has one yet."}</p>;
  return <>
    <div className="table-wrap"><table className="data-table compact">
      <thead><tr><th>Router</th><th>Pool</th><th>Ranges</th><th className="num">In use</th><th>Recorded prefix</th></tr></thead>
      <tbody>{data.pools.map((p) => <tr key={p.id}>
        <td>{p.device.name}</td><td><strong>{p.name}</strong>{p.nextPool ? <small className="nms-sub"> then {p.nextPool}</small> : null}</td><td><code>{p.ranges}</code></td>
        <td className={`num ${p.utilization !== null && p.utilization >= 90 ? "tone-bad-ink" : ""}`}>{p.used} / {p.size}{p.utilization !== null ? ` (${p.utilization} %)` : ""}</td>
        <td>{p.prefix ? <><code>{p.prefix.cidr}</code> <small className="nms-sub">{USE_LABEL[p.prefix.use] ?? p.prefix.use}</small></> : <span className="nms-sub">none: record one under Prefixes</span>}</td>
      </tr>)}</tbody>
    </table></div>
    <p className="nms-hint">In use = what the router has handed out of the pool now (DHCP leases and PPPoE sessions). Read every 15 minutes; leases appear under Addresses (source DHCP lease). Nothing is changed on the router.</p>
  </>;
}

function Problems({ problems }: { problems: Problem[] }) {
  if (!problems.length) return <p className="nms-hint">No conflicts found: no address used twice, no fixed address inside a pool, nothing nearly full.</p>;
  return <ul className="nms-ipam-problems">{problems.map((p, i) => <Fragment key={i}><li className={p.severity}><AlertTriangle size={13} aria-hidden /><span>{p.message}</span></li></Fragment>)}</ul>;
}
