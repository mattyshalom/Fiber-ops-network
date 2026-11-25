"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

/** POP profile stored under Asset.properties.pop (see app/api/pops/route.ts). */
type PopProfile = {
  siteCode?: string;
  siteName?: string;
  siteType?: string;
  regionId?: string | null;
  ownership?: string;
  address?: string;
  powerSource?: string;
  powerCapacityKva?: number | string;
  powerDrawKva?: number | string;
  floorAreaSqm?: number | string;
  contactPerson?: string;
  contactPhone?: string;
  accessNotes?: string;
  needsReview?: boolean;
  capacity?: Record<string, unknown>;
  [key: string]: unknown;
};

type Pop = {
  id: string;
  code: string;
  name: string;
  status: string;
  version: number;
  regionId?: string | null;
  project?: { id: string; name: string; code: string } | null;
  properties?: { pop?: PopProfile; [key: string]: unknown };
};

type CapacityResp = {
  metrics: {
    racks: { total: number; used: number; utilizationPct: number | null };
    odfPorts: { total: number; used: number; utilizationPct: number | null };
    fiberPorts: { total: number; used: number; utilizationPct: number | null };
  };
};

const READINESS = ["ALL", "PLANNED", "INSTALLED", "COMMISSIONED", "DAMAGED", "RETIRED"];
const SITE_TYPES = ["ALL", "PRIMARY_POP", "SECONDARY_POP", "EDGE_POP", "CABINET"];

function pct(v: number | null | undefined) {
  return v == null ? "—" : `${v}%`;
}

export function PopWorkspace({ initialSelectedId }: { initialSelectedId?: string | null }) {
  const [pops, setPops] = useState<Pop[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [readiness, setReadiness] = useState("ALL");
  const [siteType, setSiteType] = useState("ALL");
  const [selectedId, setSelectedId] = useState<string>(initialSelectedId ?? "");
  const [capacity, setCapacity] = useState<CapacityResp | null>(null);
  const [tab, setTab] = useState<"profile" | "capacity" | "equipment" | "checklist" | "audit">("profile");
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState<Array<{ id: string; action: string; createdAt: string; actor?: { displayName?: string | null } | null }>>([]);
  const [equipment, setEquipment] = useState<Array<{ id: string; code: string; name: string; type: string; status: string; properties?: Record<string, unknown> }>>([]);
  const [reason, setReason] = useState("");
  const [equipMode, setEquipMode] = useState<"create" | "link">("create");
  const [equipCode, setEquipCode] = useState("");
  const [equipName, setEquipName] = useState("");
  const [equipType, setEquipType] = useState("RACK");
  const [equipStatus, setEquipStatus] = useState<"PLANNED" | "INSTALLED" | "COMMISSIONED" | "DAMAGED" | "RETIRED">("PLANNED");
  const [linkAssetId, setLinkAssetId] = useState("");
  const [linkQuery, setLinkQuery] = useState("");
  const [candidates, setCandidates] = useState<Array<{ id: string; code: string; name: string; type: string; status: string; equipmentType: string | null; linkedPopCode: string | null }>>([]);
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileForm, setProfileForm] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams();
      if (readiness !== "ALL") qs.set("readiness", readiness);
      if (search.trim()) qs.set("search", search.trim());
      const r = await fetch(`/api/pops${qs.toString() ? `?${qs}` : ""}`, { credentials: "include" });
      const d = await r.json().catch(() => []);
      if (!r.ok) throw new Error(d.error || "Failed to load POPs.");
      const items = Array.isArray(d) ? d : Array.isArray(d.items) ? d.items : [];
      setPops(items);
      if (selectedId && !items.some((p: Pop) => p.id === selectedId)) setSelectedId("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load POPs.");
    } finally {
      setLoading(false);
    }
  }, [readiness, search, selectedId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (initialSelectedId) setSelectedId(initialSelectedId);
  }, [initialSelectedId]);

  const filtered = useMemo(() => {
    return pops.filter((p) => {
      const st = p.properties?.pop?.siteType ?? "";
      if (siteType !== "ALL" && st !== siteType) return false;
      return true;
    });
  }, [pops, siteType]);

  const selected = pops.find((p) => p.id === selectedId) ?? null;

  useEffect(() => {
    if (!selectedId) { setCapacity(null); setAudit([]); setEquipment([]); return; }
    fetch(`/api/pops/${selectedId}/capacity`, { credentials: "include" })
      .then((r) => r.json()).then((d) => { if (d?.metrics) setCapacity(d); else setCapacity(null); }).catch(() => setCapacity(null));
    fetch(`/api/audit?entityType=Asset&entityId=${encodeURIComponent(selectedId)}&take=50`, { credentials: "include" })
      .then((r) => r.json()).then((d) => setAudit(Array.isArray(d?.events) ? d.events : Array.isArray(d) ? d : [])).catch(() => setAudit([]));
    fetch(`/api/pops/${selectedId}/equipment`, { credentials: "include" })
      .then((r) => r.json()).then((d) => {
        const eq = d && typeof d === "object" && Array.isArray((d as { equipment?: Array<{ id: string; code: string; name: string; type: string; status: string; properties?: Record<string, unknown> }> }).equipment)
          ? (d as { equipment: Array<{ id: string; code: string; name: string; type: string; status: string; properties?: Record<string, unknown> }> }).equipment
          : [];
        setEquipment(eq);
      }).catch(() => setEquipment([]));
  }, [selectedId, pops]);

  useEffect(() => {
    if (!selectedId || tab !== "equipment" || equipMode !== "link") return;
    const t = window.setTimeout(() => {
      const qs = new URLSearchParams({ candidates: "1" });
      if (linkQuery.trim()) qs.set("q", linkQuery.trim());
      fetch(`/api/pops/${selectedId}/equipment?${qs}`, { credentials: "include" })
        .then((r) => r.json()).then((d) => setCandidates(Array.isArray(d?.candidates) ? d.candidates : [])).catch(() => setCandidates([]));
    }, 250);
    return () => window.clearTimeout(t);
  }, [selectedId, tab, equipMode, linkQuery, pops]);

  const act = async (fn: () => Promise<Response>) => {
    setBusy(true); setError("");
    try {
      const r = await fn();
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Action failed" + (d.code === "VERSION_CONFLICT" ? " (version conflict, refreshed)" : ""));
      await load();
      return d;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  const setReadinessState = async (targetStatus: string) => {
    if (!selected) return;
    await act(() => fetch(`/api/pops/${selected.id}/readiness`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetStatus, reason: reason || undefined, version: selected.version }),
    }));
    setReason("");
  };

  // evidenceUrl: undefined = leave unchanged, null = clear, string = set.
  const updateChecklist = async (itemId: string, status: "PENDING" | "DONE" | "NA", waiverReason?: string, evidenceUrl?: string | null) => {
    if (!selected) return;
    await act(() => fetch(`/api/pops/${selected.id}/checklist/${itemId}`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, waiverReason: waiverReason || undefined, evidenceUrl: evidenceUrl === undefined ? undefined : evidenceUrl || null, version: selected.version }),
    }));
  };

  const editEvidence = async (item: Record<string, unknown>) => {
    const current = item.evidenceUrl ? String(item.evidenceUrl) : "";
    const next = window.prompt("Evidence URL (leave blank to clear):", current);
    if (next === null) return;
    const trimmed = next.trim();
    const status = String(item.status ?? "PENDING") as "PENDING" | "DONE" | "NA";
    await updateChecklist(String(item.id), status, undefined, trimmed || null);
  };

  const exportCsv = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/exports/pops", { credentials: "include" });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.error || "Failed to export POPs.");
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "thinknet-pops.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to export POPs.");
    } finally {
      setBusy(false);
    }
  };

  const createEquipment = async () => {
    if (!selected) return;
    if (!equipCode.trim() || !equipName.trim()) {
      setError("Equipment code and name are required.");
      return;
    }
    await act(() => fetch(`/api/pops/${selected.id}/equipment`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: equipCode.trim(),
        name: equipName.trim(),
        equipmentType: equipType,
        type: equipType,
        status: equipStatus,
      }),
    }));
    setEquipCode("");
    setEquipName("");
  };

  const linkEquipment = async () => {
    if (!selected) return;
    if (!linkAssetId.trim()) {
      setError("Choose the equipment to link from the list.");
      return;
    }
    await act(() => fetch(`/api/pops/${selected.id}/equipment`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "link", assetId: linkAssetId.trim() }),
    }));
    setLinkAssetId("");
  };

  const unlinkEquipment = async (asset: { id: string; code: string }) => {
    if (!selected || !window.confirm(`Unlink ${asset.code} from ${selected.code}? The equipment record is kept.`)) return;
    await act(() => fetch(`/api/pops/${selected.id}/equipment`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "unlink", assetId: asset.id }),
    }));
  };

  const startProfileEdit = () => {
    if (!selected) return;
    const pop = (selected.properties as Record<string, unknown> | undefined)?.pop as Record<string, unknown> | undefined;
    setProfileForm({
      code: selected.code ?? "",
      name: selected.name ?? "",
      siteCode: String(pop?.siteCode ?? selected.code ?? ""),
      siteName: String(pop?.siteName ?? selected.name ?? ""),
      siteType: String(pop?.siteType ?? "SECONDARY_POP"),
      ownership: String(pop?.ownership ?? "UNKNOWN"),
      regionId: String(pop?.regionId ?? selected.regionId ?? ""),
      address: String(pop?.address ?? ""),
      powerSource: String(pop?.powerSource ?? ""),
      powerCapacityKva: pop?.powerCapacityKva != null ? String(pop.powerCapacityKva) : "",
      powerDrawKva: pop?.powerDrawKva != null ? String(pop.powerDrawKva) : "",
      floorAreaSqm: pop?.floorAreaSqm != null ? String(pop.floorAreaSqm) : "",
      contactPerson: String(pop?.contactPerson ?? ""),
      contactPhone: String(pop?.contactPhone ?? ""),
      accessNotes: String(pop?.accessNotes ?? ""),
    });
    setEditingProfile(true);
  };

  const cancelProfileEdit = () => {
    setEditingProfile(false);
    setProfileForm({});
  };

  const saveProfile = async () => {
    if (!selected) return;
    const body: Record<string, unknown> = {
      version: selected.version,
    };
    if (profileForm.code && profileForm.code !== selected.code) body.code = profileForm.code.trim();
    if (profileForm.name && profileForm.name !== selected.name) body.name = profileForm.name.trim();
    const popPatch: Record<string, unknown> = {};
    if (profileForm.siteCode) popPatch.siteCode = profileForm.siteCode.trim();
    if (profileForm.siteName) popPatch.siteName = profileForm.siteName.trim();
    if (profileForm.siteType) popPatch.siteType = profileForm.siteType;
    if (profileForm.ownership) popPatch.ownership = profileForm.ownership;
    if (profileForm.regionId !== undefined) popPatch.regionId = profileForm.regionId || null;
    if (profileForm.address !== undefined) popPatch.address = profileForm.address || null;
    if (profileForm.powerSource) popPatch.powerSource = profileForm.powerSource;
    if (profileForm.powerCapacityKva) popPatch.powerCapacityKva = Number(profileForm.powerCapacityKva);
    if (profileForm.powerDrawKva) popPatch.powerDrawKva = Number(profileForm.powerDrawKva);
    if (profileForm.floorAreaSqm) popPatch.floorAreaSqm = Number(profileForm.floorAreaSqm);
    if (profileForm.contactPerson !== undefined) popPatch.contactPerson = profileForm.contactPerson || null;
    if (profileForm.contactPhone !== undefined) popPatch.contactPhone = profileForm.contactPhone || null;
    if (profileForm.accessNotes !== undefined) popPatch.accessNotes = profileForm.accessNotes || null;
    body.pop = popPatch;
    await act(() => fetch(`/api/pops/${selected.id}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
    setEditingProfile(false);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-lg font-semibold">POP Management</h2>
        <div className="flex gap-2">
          <button className="soft-button" onClick={load} disabled={busy}>Refresh</button>
          <button className="soft-button" onClick={exportCsv}>Export CSV</button>
        </div>
      </div>
      {error && <div className="banner danger">{error}</div>}

      <div className="flex flex-wrap gap-2 items-end">
        <label className="text-sm">Search <input className="text-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Code or name" /></label>
        <label className="text-sm">Readiness <select className="text-input" value={readiness} onChange={(e) => setReadiness(e.target.value)}>{READINESS.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
        <label className="text-sm">Site type <select className="text-input" value={siteType} onChange={(e) => setSiteType(e.target.value)}>{SITE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</select></label>
      </div>

      <div className="grid" style={{ gridTemplateColumns: selected ? "1.2fr 1fr" : "1fr", gap: 12 }}>
        <div className="table-wrap">
          {loading ? <div>Loading POPs…</div> : (
            <table className="w-full text-sm">
              <thead><tr><th style={{textAlign:"left"}}>Code</th><th style={{textAlign:"left"}}>Name</th><th>Site type</th><th>Readiness</th><th>Racks (used/total)</th><th>ODF ports (used/total)</th><th>Fiber ports (used/total)</th><th>Util.</th><th>Review</th></tr></thead>
              <tbody>
                {filtered.map((p) => {
                  const pop: PopProfile = p.properties?.pop ?? {};
                  const cap = pop.capacity ?? {};
                  const racksUsed = Number(cap.racksUsed ?? 0) || 0;
                  const racksTotal = Number(cap.racksTotal ?? 0) || 0;
                  const odfUsed = Number(cap.odfPortsUsed ?? 0) || 0;
                  const odfTotal = Number(cap.odfPortsTotal ?? 0) || 0;
                  const fiberUsed = Number(cap.fiberPortsUsed ?? 0) || 0;
                  const fiberTotal = Number(cap.fiberPortsTotal ?? 0) || 0;
                  const rackPct = racksTotal > 0 ? Math.round((racksUsed / racksTotal) * 100) : null;
                  const sel = p.id === selectedId;
                  return (
                    <tr key={p.id} onClick={() => setSelectedId(p.id)} style={{ cursor: "pointer", background: sel ? "var(--surface-2, #f3f4f6)" : undefined }}>
                      <td>{p.code}</td>
                      <td>{p.name}</td>
                      <td>{pop.siteType ?? "—"}</td>
                      <td><span className="state-pill">{p.status}</span></td>
                      <td>{racksUsed}/{racksTotal}</td>
                      <td>{odfUsed}/{odfTotal}</td>
                      <td>{fiberUsed}/{fiberTotal}</td>
                      <td>{rackPct == null ? "—" : `${rackPct}%`}</td>
                      <td>{pop.needsReview ? "!" : ""}</td>
                    </tr>
                  );
                })}
                {!filtered.length && <tr><td colSpan={7} style={{padding:12, textAlign:"center"}}>No POPs found.</td></tr>}
              </tbody>
            </table>
          )}
        </div>

        {selected && (
          <div className="card" style={{ padding: 12 }}>
            <div className="flex items-center justify-between">
              <div><strong>{selected.code}</strong> — {selected.name} <span className="text-xs text-gray-500">v{selected.version}</span></div>
              <button className="text-action" onClick={() => setSelectedId("")}>Close</button>
            </div>
            <div className="flex gap-2 mt-2 flex-wrap">
              {(["profile","capacity","equipment","checklist","audit"] as const).map((t) => (
                <button key={t} className={`soft-button ${tab===t?"active":""}`} onClick={() => setTab(t)}>{t}</button>
              ))}
            </div>

            {tab === "profile" && (
              <div className="mt-2 text-sm space-y-2">
                {!editingProfile ? (
                  <>
                    <div><b>Status:</b> {selected.status}</div>
                    <div><b>Site code:</b> {selected.properties?.pop?.siteCode ?? selected.code}</div>
                    <div><b>Site name:</b> {selected.properties?.pop?.siteName ?? selected.name}</div>
                    <div><b>Site type:</b> {selected.properties?.pop?.siteType ?? "—"}</div>
                    <div><b>Region:</b> {selected.properties?.pop?.regionId ?? selected.regionId ?? "—"}</div>
                    <div><b>Ownership:</b> {selected.properties?.pop?.ownership ?? "—"}</div>
                    <div><b>Address:</b> {selected.properties?.pop?.address ?? "—"}</div>
                    <div><b>Power:</b> {selected.properties?.pop?.powerSource ?? "—"} / {selected.properties?.pop?.powerCapacityKva ?? "—"} kVA (draw {selected.properties?.pop?.powerDrawKva ?? "—"})</div>
                    <div><b>Floor area:</b> {selected.properties?.pop?.floorAreaSqm ?? "—"} sqm</div>
                    <div><b>Contact:</b> {selected.properties?.pop?.contactPerson ?? "—"} {selected.properties?.pop?.contactPhone ?? ""}</div>
                    <div><b>Access notes:</b> {selected.properties?.pop?.accessNotes ?? "—"}</div>
                    <button className="soft-button" onClick={startProfileEdit}>Edit profile</button>
                    <div className="mt-2"><b>Readiness transition</b></div>
                    <div className="flex gap-2 flex-wrap items-center">
                      <input className="text-input" placeholder="Reason (if required)" value={reason} onChange={(e) => setReason(e.target.value)} style={{width:200}} />
                      {["PLANNED","INSTALLED","COMMISSIONED","DAMAGED","RETIRED"].filter(s => s !== selected.status).map((s) => (
                        <button key={s} className="soft-button" disabled={busy} onClick={() => setReadinessState(s)}>{s}</button>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <label className="text-xs">Code <input className="text-input" value={profileForm.code ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, code: e.target.value }))} /></label>
                      <label className="text-xs">Name <input className="text-input" value={profileForm.name ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, name: e.target.value }))} /></label>
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <label className="text-xs">Site code <input className="text-input" value={profileForm.siteCode ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, siteCode: e.target.value }))} /></label>
                      <label className="text-xs">Site name <input className="text-input" value={profileForm.siteName ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, siteName: e.target.value }))} /></label>
                      <label className="text-xs">Site type
                        <select className="text-input" value={profileForm.siteType ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, siteType: e.target.value }))}>
                          {["PRIMARY_POP","SECONDARY_POP","EDGE_POP","CABINET"].map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </label>
                      <label className="text-xs">Ownership
                        <select className="text-input" value={profileForm.ownership ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, ownership: e.target.value }))}>
                          {["OWNED","LEASED","PARTNER","UNKNOWN"].map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </label>
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <label className="text-xs">Region ID <input className="text-input" value={profileForm.regionId ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, regionId: e.target.value }))} placeholder="uuid or blank" /></label>
                      <label className="text-xs">Address <input className="text-input" value={profileForm.address ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, address: e.target.value }))} style={{ minWidth: 200 }} /></label>
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <label className="text-xs">Power source
                        <select className="text-input" value={profileForm.powerSource ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, powerSource: e.target.value }))}>
                          <option value="">—</option>
                          {["GRID","SOLAR","GENERATOR","UPS","HYBRID","UNKNOWN"].map((p) => <option key={p} value={p}>{p}</option>)}
                        </select>
                      </label>
                      <label className="text-xs">Power capacity kVA <input className="text-input" value={profileForm.powerCapacityKva ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, powerCapacityKva: e.target.value }))} /></label>
                      <label className="text-xs">Power draw kVA <input className="text-input" value={profileForm.powerDrawKva ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, powerDrawKva: e.target.value }))} /></label>
                      <label className="text-xs">Floor area sqm <input className="text-input" value={profileForm.floorAreaSqm ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, floorAreaSqm: e.target.value }))} /></label>
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <label className="text-xs">Contact person <input className="text-input" value={profileForm.contactPerson ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, contactPerson: e.target.value }))} /></label>
                      <label className="text-xs">Contact phone <input className="text-input" value={profileForm.contactPhone ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, contactPhone: e.target.value }))} /></label>
                    </div>
                    <label className="text-xs block">Access notes <textarea className="text-input" rows={2} value={profileForm.accessNotes ?? ""} onChange={(e) => setProfileForm((f) => ({ ...f, accessNotes: e.target.value }))} style={{ width: "100%" }} /></label>
                    <div className="flex gap-2">
                      <button className="soft-button" disabled={busy} onClick={() => void saveProfile()}>Save</button>
                      <button className="soft-button" disabled={busy} onClick={cancelProfileEdit}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {tab === "capacity" && (
              <div className="mt-2 text-sm space-y-1">
                {!capacity ? <div>Loading capacity…</div> : (
                  <>
                    <div><b>Racks:</b> {capacity.metrics.racks.used}/{capacity.metrics.racks.total} ({pct(capacity.metrics.racks.utilizationPct)})</div>
                    <div><b>ODF ports:</b> {capacity.metrics.odfPorts.used}/{capacity.metrics.odfPorts.total} ({pct(capacity.metrics.odfPorts.utilizationPct)})</div>
                    <div><b>Fiber ports:</b> {capacity.metrics.fiberPorts.used}/{capacity.metrics.fiberPorts.total} ({pct(capacity.metrics.fiberPorts.utilizationPct)})</div>
                  </>
                )}
              </div>
            )}

            {tab === "equipment" && (
              <div className="mt-2 text-sm space-y-2">
                <div className="text-xs text-gray-500">Equipment at this POP is listed below. &quot;Create equipment&quot; adds a new item already linked here; &quot;Link existing asset&quot; moves an asset you already have (or one at another POP) here.</div>
                <div className="border rounded p-2 space-y-2">
                  <div className="flex gap-2 flex-wrap">
                    <button className={`soft-button ${equipMode === "create" ? "active" : ""}`} onClick={() => setEquipMode("create")}>Create equipment</button>
                    <button className={`soft-button ${equipMode === "link" ? "active" : ""}`} onClick={() => setEquipMode("link")}>Link existing asset</button>
                  </div>
                  {equipMode === "create" ? (
                    <div className="flex flex-wrap gap-2 items-end">
                      <label className="text-xs">Code <input className="text-input" value={equipCode} onChange={(e) => setEquipCode(e.target.value)} placeholder="e.g. RACK-01" /></label>
                      <label className="text-xs">Name <input className="text-input" value={equipName} onChange={(e) => setEquipName(e.target.value)} placeholder="Equipment name" /></label>
                      <label className="text-xs">Equip. type
                        <select className="text-input" value={equipType} onChange={(e) => setEquipType(e.target.value)}>
                          {["RACK", "ODF", "OLT", "ROUTER", "SWITCH", "POWER", "OTHER"].map((t) => <option key={t} value={t}>{t}</option>)}
                        </select>
                      </label>
                      <label className="text-xs">Status
                        <select className="text-input" value={equipStatus} onChange={(e) => setEquipStatus(e.target.value as typeof equipStatus)}>
                          {["PLANNED", "INSTALLED", "COMMISSIONED", "DAMAGED", "RETIRED"].map((s) => <option key={s} value={s}>{s}</option>)}
                        </select>
                      </label>
                      <button className="soft-button" disabled={busy} onClick={() => void createEquipment()}>Create & link</button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2 items-end">
                      <label className="text-xs">Search <input className="text-input" value={linkQuery} onChange={(e) => setLinkQuery(e.target.value)} placeholder="Code or name, e.g. OLT" /></label>
                      <label className="text-xs">Equipment / asset
                        <select className="text-input" value={linkAssetId} onChange={(e) => setLinkAssetId(e.target.value)} style={{ minWidth: 280 }}>
                          <option value="">{candidates.length ? "Choose…" : linkQuery ? "Nothing matches" : "No other assets to link"}</option>
                          {candidates.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name} ({c.equipmentType ?? c.type}){c.linkedPopCode ? ` · now at ${c.linkedPopCode}` : ""}</option>)}
                        </select>
                      </label>
                      <button className="soft-button" disabled={busy || !linkAssetId} onClick={() => void linkEquipment()}>Link to POP</button>
                    </div>
                  )}
                </div>
                {equipment.length ? (
                  <table className="w-full text-sm"><thead><tr><th style={{textAlign:"left"}}>Code</th><th style={{textAlign:"left"}}>Name</th><th>Type</th><th>Equip. type</th><th>Status</th><th /></tr></thead>
                    <tbody>{equipment.map((a) => <tr key={a.id}><td>{a.code}</td><td>{a.name}</td><td>{a.type}</td><td>{String((a.properties && typeof a.properties === "object" ? (a.properties as Record<string, unknown>).equipmentType : undefined) ?? a.type)}</td><td>{a.status}</td><td><button className="text-action" disabled={busy} onClick={() => void unlinkEquipment(a)}>Unlink</button></td></tr>)}</tbody>
                  </table>
                ) : <div>No equipment linked to this POP yet.</div>}
              </div>
            )}

            {tab === "checklist" && (() => {
              const popProps = (selected.properties as Record<string, unknown> | undefined)?.pop as Record<string, unknown> | undefined;
              const checklist = (popProps?.checklist as Array<Record<string, unknown>> | undefined) ?? [];
              return (
                <div className="mt-2 text-sm space-y-2">
                  {checklist.map((item) => (
                    <div key={String(item.id)} className="flex items-center justify-between gap-2 border-b pb-1">
                      <div>
                        <div>{String(item.label)} {item.required ? <span className="text-xs">(required)</span> : null}</div>
                        <div className="text-xs text-gray-500">Status: {String(item.status)}{item.evidenceUrl ? <> · evidence: <a href={String(item.evidenceUrl)} target="_blank" rel="noreferrer">link</a></> : null}{item.waiverReason ? ` · waiver: ${String(item.waiverReason)}` : ""}</div>
                      </div>
                      <div className="flex gap-1">
                        <button className="text-action" disabled={busy} onClick={() => {
                          const evidence = window.prompt("Evidence URL (optional):") || "";
                          void updateChecklist(String(item.id), "DONE", undefined, evidence.trim() || undefined);
                        }}>Done</button>
                        <button className="text-action" disabled={busy} onClick={() => void updateChecklist(String(item.id), "PENDING")}>Pending</button>
                        <button className="text-action" disabled={busy} onClick={() => {
                          const wr = window.prompt("Waiver reason (required for required items):") || "";
                          if (!wr.trim()) return;
                          void updateChecklist(String(item.id), "NA", wr.trim());
                        }}>N/A (waive)</button>
                        <button className="text-action" disabled={busy} onClick={() => void editEvidence(item)}>Evidence</button>
                      </div>
                    </div>
                  ))}
                  {!checklist.length && <div>No checklist instance.</div>}
                </div>
              );
            })()}

            {tab === "audit" && (
              <div className="mt-2 text-sm space-y-1" style={{ maxHeight: 320, overflow: "auto" }}>
                {audit.map((e) => (
                  <div key={e.id} className="border-b pb-1">
                    <div><b>{e.action}</b> <span className="text-xs text-gray-500">{new Date(e.createdAt).toLocaleString()}</span></div>
                    <div className="text-xs">{e.actor?.displayName ?? "System"}</div>
                  </div>
                ))}
                {!audit.length && <div>No audit events.</div>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}