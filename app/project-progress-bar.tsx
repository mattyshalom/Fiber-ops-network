"use client";
import { useCallback, useEffect, useState } from "react";

type Stage = { id: string; name: string; order: number; status: string; completedAt: string | null };

export function ProjectProgressBar({ projectId }: { projectId: string }) {
  const [stages, setStages] = useState<Stage[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await fetch(`/api/projects/${projectId}/stages`, { credentials: "include" });
      const d = await r.json().catch(() => ([]));
      if (!r.ok) throw new Error((d && d.error) || "Failed to load stages");
      setStages(Array.isArray(d) ? d : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load stages");
      setStages([]);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { load(); }, [load]);

  const init = async () => {
    setBusy(true); setError("");
    try {
      const r = await fetch(`/api/projects/${projectId}/stages`, { method: "POST", credentials: "include" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Failed to initialize stages");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to initialize stages");
    } finally {
      setBusy(false);
    }
  };

  const updateStatus = async (stageId: string, status: string) => {
    setBusy(true); setError("");
    try {
      const r = await fetch(`/api/projects/${projectId}/stages`, {
        method: "PATCH", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stageId, status }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "Failed to update stage");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update stage");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div>Loading stages…</div>;
  if (stages.length === 0) return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <h3 className="section-heading" style={{ margin: 0 }}><span className="eyebrow">Project progress</span></h3>
      <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>No stages initialized for this project yet.</p>
      <button onClick={init} disabled={busy} className="soft-button" style={{ alignSelf: "flex-start" }}>
        {busy ? "Working…" : "Initialize stages"}
      </button>
      {error && <div className="banner danger">{error}</div>}
    </div>
  );

  const completed = stages.filter((s) => s.status === "COMPLETE").length;
  const pct = Math.round((completed / stages.length) * 100);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {error && <div className="banner danger">{error}</div>}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h3 className="section-heading" style={{ margin: 0 }}><span className="eyebrow">Project progress</span></h3>
        <span style={{ fontSize: 12, fontWeight: 600 }}>{pct}% complete ({completed}/{stages.length})</span>
      </div>
      <div style={{ width: "100%", background: "#e5e7eb", borderRadius: 999, height: 10, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, background: "var(--blue, #1d6fd1)", height: 10, borderRadius: 999, transition: "width .2s ease" }} />
      </div>
      <ol style={{ listStyle: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        {stages.map((s) => (
          <li key={s.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 0", borderBottom: "1px solid var(--line, #e5e7eb)", fontSize: 13 }}>
            <span style={{ textDecoration: s.status === "COMPLETE" ? "line-through" : "none", color: s.status === "COMPLETE" ? "var(--muted)" : "inherit" }}>
              {s.order}. {s.name}
            </span>
            <select
              value={s.status}
              disabled={busy}
              onChange={(e) => updateStatus(s.id, e.target.value)}
              className="select-input"
              style={{ fontSize: 12, padding: "4px 8px", minWidth: 130 }}
            >
              <option value="NOT_STARTED">Not started</option>
              <option value="IN_PROGRESS">In progress</option>
              <option value="COMPLETE">Complete</option>
            </select>
          </li>
        ))}
      </ol>
    </div>
  );
}