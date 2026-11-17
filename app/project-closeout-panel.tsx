"use client";
import { useCallback, useEffect, useState } from "react";
import type { WaiverRecord } from "@/lib/closeout";

type Closeout = {
  id: string; projectId: string; version: number; status: string;
  gates: Record<string, { status: string; evidence?: string | null }>;
  waivers: WaiverRecord[]; signoffs: Record<string, { userId: string; at: string; note?: string | null }>;
  closedAt: string | null; snapshotHash?: string | null; punchOpenCount?: number;
};

const GATES = ["asBuilt", "boqReconciliation", "punchList", "handover", "signOff"];
const GATE_LABELS: Record<string, string> = {
  asBuilt: "As-built docs",
  boqReconciliation: "BOQ reconciliation",
  punchList: "Punch list",
  handover: "Handover",
  signOff: "Sign-off",
};
const REQUIRED_SIGNOFFS = ["PROJECT_MANAGER", "NOC_ENGINEER", "INVENTORY_MANAGER", "ORG_ADMIN"] as const;
const SIGNOFF_LABELS: Record<string, string> = {
  PROJECT_MANAGER: "Project Manager",
  NOC_ENGINEER: "NOC Engineer",
  INVENTORY_MANAGER: "Inventory Manager",
  ORG_ADMIN: "Org Admin (final)",
};

export function ProjectCloseoutPanel({ projectId }: { projectId: string }) {
  const [closeout, setCloseout] = useState<Closeout | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [waiverReason, setWaiverReason] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await fetch(`/api/projects/${projectId}/closeout`, { credentials: "include" });
      if (r.ok) setCloseout(await r.json());
      else setCloseout(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load"); }
    setLoading(false);
  }, [projectId]);
  useEffect(() => { load(); }, [load]);

  const act = async (fn: () => Promise<Response | void>) => {
    setBusy(true); setError("");
    try {
      const r = await fn();
      if (r && !r.ok) {
        const d = await r.json().catch(() => ({}));
        const reasons = Array.isArray(d.reasons) ? ` ${d.reasons.join(" ")}` : "";
        throw new Error((d.error || "Action failed") + reasons + (d.code === "VERSION_CONFLICT" ? " (refresh and retry)" : ""));
      }
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Action failed"); }
    finally { setBusy(false); }
  };

  const init = () => act(() => fetch(`/api/projects/${projectId}/closeout`, { method: "POST", credentials: "include" }));

  const updateGate = (gate: string, status: string) => {
    if (!closeout) return;
    return act(() => fetch(`/api/projects/${projectId}/closeout/gates/${gate}`, {
      method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, version: closeout.version }),
    }));
  };

  const waiveGate = (gate: string) => {
    if (!closeout) return;
    const reason = waiverReason[gate]?.trim();
    if (!reason) { setError("Waiver reason required"); return; }
    return act(() => fetch(`/api/projects/${projectId}/closeout/waivers`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gate, reason, version: closeout.version }),
    }));
  };

  const signOff = (role: string) => {
    if (!closeout) return;
    return act(() => fetch(`/api/projects/${projectId}/closeout/signoffs`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role, version: closeout.version }),
    }));
  };

  const closeProject = () => {
    if (!closeout) return;
    return act(() => fetch(`/api/projects/${projectId}/close`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: closeout.version }),
    }));
  };

  const reopen = () => {
    if (!closeout) return;
    return act(() => fetch(`/api/projects/${projectId}/reopen`, {
      method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: closeout.version }),
    }));
  };

  if (loading) return <div>Loading closeout…</div>;
  if (!closeout) return (
    <div className="text-center py-2">
      <button onClick={() => init()} disabled={busy} className="soft-button">
        {busy ? "Working…" : "Initiate closeout"}
      </button>
      {error && <div className="banner danger mt-2">{error}</div>}
    </div>
  );

  const allResolved = GATES.every((g) => {
    const s = closeout.gates?.[g]?.status;
    return s === "PASSED" || s === "WAIVED" || s === "NA";
  });
  const allSigned = REQUIRED_SIGNOFFS.every((r) => closeout.signoffs?.[r]?.userId);
  const punchOpen = closeout.punchOpenCount ?? 0;
  const canClose = allResolved && allSigned && punchOpen === 0;
  const isClosed = closeout.status === "CLOSED";

  return (
    <div className="space-y-3">
      {error && <div className="banner danger">{error}</div>}
      <div className="flex items-center justify-between">
        <span className="text-sm"><strong>Status:</strong> {closeout.status}</span>
        <span className="text-xs text-gray-500">v{closeout.version}{closeout.snapshotHash ? ` · snapshot ${closeout.snapshotHash.slice(0, 8)}` : ""}</span>
      </div>

      <div className="table-wrap">
        <table className="w-full text-sm">
          <thead><tr><th style={{textAlign:"left"}}>Gate</th><th>Status</th><th style={{textAlign:"left"}}>Actions</th></tr></thead>
          <tbody>
            {GATES.map((g) => {
              const st = closeout.gates?.[g]?.status ?? "PENDING";
              return (
                <tr key={g}>
                  <td>{GATE_LABELS[g] ?? g}</td>
                  <td><span className={`state-pill ${st === "PASSED" ? "ok" : st === "WAIVED" ? "warn" : st === "NA" ? "muted" : ""}`}>{st}</span></td>
                  <td>
                    {!isClosed && (
                      <div className="flex flex-wrap gap-2 items-center">
                        <button className="text-action" disabled={busy || st === "PASSED"} onClick={() => updateGate(g, "PASSED")}>Pass</button>
                        <button className="text-action" disabled={busy || st === "NA"} onClick={() => updateGate(g, "NA")}>N/A</button>
                        <input className="text-input" style={{width:140, padding:"2px 6px"}} placeholder="Waiver reason" value={waiverReason[g] ?? ""} onChange={(e) => setWaiverReason((p) => ({ ...p, [g]: e.target.value }))} />
                        <button className="text-action danger" disabled={busy} onClick={() => waiveGate(g)}>Waive</button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div>
        <div className="text-sm font-medium mb-1">Required sign-offs</div>
        <div className="flex flex-wrap gap-2">
          {REQUIRED_SIGNOFFS.map((role) => {
            const done = Boolean(closeout.signoffs?.[role]?.userId);
            return (
              <button key={role} className={`soft-button ${done ? "ok" : ""}`} disabled={busy || isClosed || done} onClick={() => signOff(role)} title={done ? `Signed at ${closeout.signoffs?.[role]?.at}` : "Record sign-off (role-eligible user)"}>
                {done ? "✓ " : ""}{SIGNOFF_LABELS[role]}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        {!isClosed && <button className="primary-button" disabled={busy || !canClose} onClick={closeProject}>Close project</button>}
        {isClosed && <button className="soft-button" disabled={busy} onClick={reopen}>Reopen (admin)</button>}
      </div>
      {!canClose && !isClosed && <div className="text-xs text-gray-500">Close requires: all gates resolved, all required sign-offs, and no open punch items{typeof closeout.punchOpenCount === "number" ? ` (open punch: ${closeout.punchOpenCount})` : ""}.</div>}
      {closeout.closedAt && <div className="text-xs text-gray-500">Closed at: {new Date(closeout.closedAt).toLocaleString()}</div>}
    </div>
  );
}