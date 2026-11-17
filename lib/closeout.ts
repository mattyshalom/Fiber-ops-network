import { snapshotHash } from "./properties-merge";

export const CLOSEOUT_GATES = ["asBuilt", "boqReconciliation", "punchList", "handover", "signOff"] as const;
export type CloseoutGate = (typeof CLOSEOUT_GATES)[number];
export const GATE_STATUSES = ["PENDING", "PASSED", "WAIVED", "NA"] as const;
export type GateStatus = (typeof GATE_STATUSES)[number];
export const REQUIRED_SIGNOFF_ROLES = ["PROJECT_MANAGER", "NOC_ENGINEER", "INVENTORY_MANAGER", "ORG_ADMIN"] as const;
export type SignoffRole = (typeof REQUIRED_SIGNOFF_ROLES)[number];
export const BOQ_VARIANCE_TOLERANCE_PCT = 5;
export const LEGACY_CLOSEOUT_REASON = "legacy closure (pre-closeout workflow)";

export interface GateState {
  status: GateStatus;
  evidence?: string | null;
  note?: string | null;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

export interface WaiverRecord {
  id?: string;
  gate: CloseoutGate | string;
  reason: string;
  waivedBy: string;
  waivedAt: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
}

export interface SignoffRecord { userId: string; at: string; note?: string | null }
export type GatesMap = Partial<Record<string, GateState>>;
export type SignoffsMap = Partial<Record<string, SignoffRecord>>;

export function normalizeGates(gates: unknown): Record<string, GateState> {
  const g = (gates && typeof gates === "object" ? gates : {}) as Record<string, Partial<GateState> | undefined>;
  const out: Record<string, GateState> = {};
  for (const gate of CLOSEOUT_GATES) {
    const cur: Partial<GateState> = g[gate] ?? {};
    out[gate] = { status: (cur.status ?? "PENDING") as GateStatus, evidence: cur.evidence ?? null, note: cur.note ?? null, updatedBy: cur.updatedBy ?? null, updatedAt: cur.updatedAt ?? null };
  }
  return out;
}

export function gateResolved(gate: GateState | undefined): boolean {
  return gate?.status === "PASSED" || gate?.status === "WAIVED" || gate?.status === "NA";
}

export function allGatesResolved(input: unknown): boolean {
  // Compat: accept either gates map or legacy state { gates, punchOpenCount, signoffs }
  if (input && typeof input === "object" && "gates" in input && !Array.isArray(input)) {
    const obj = input as { gates: unknown; punchOpenCount?: number; signoffs?: unknown };
    if ("punchOpenCount" in obj || "signoffs" in obj) {
      if ((obj.punchOpenCount ?? 0) > 0) return false;
      return CLOSEOUT_GATES.every((k) => gateResolved(normalizeGates(obj.gates)[k]));
    }
  }
  const g = normalizeGates(input);
  return CLOSEOUT_GATES.every((k) => gateResolved(g[k]));
}

export function reconciliationVariancePct(planned: number, actual: number): number {
  if (planned === 0) return actual === 0 ? 0 : 100;
  return Math.round(((actual - planned) / planned) * 1000) / 10;
}
// Compat alias
export const reconciliationVariance = reconciliationVariancePct;

export function varianceWithinTolerance(planned: number, actual: number, tolerancePct = BOQ_VARIANCE_TOLERANCE_PCT): boolean {
  return Math.abs(reconciliationVariancePct(planned, actual)) <= tolerancePct;
}

export interface WaiveCheck { actorId: string; approverId?: string | null; gateOwnerId?: string | null }

/** Separation of duties: the person waiving a gate may not approve it or own it. */
export function canWaiveGateAction({ actorId, approverId = null, gateOwnerId = null }: WaiveCheck): { ok: boolean; reason?: string } {
  if (approverId && actorId === approverId) return { ok: false, reason: "Waivor and approver must differ." };
  if (gateOwnerId && actorId === gateOwnerId) return { ok: false, reason: "Cannot waive own gate." };
  return { ok: true };
}

export function requiredSignoffsComplete(signoffs: unknown): boolean {
  const s = (signoffs && typeof signoffs === "object" ? signoffs : {}) as SignoffsMap;
  return REQUIRED_SIGNOFF_ROLES.every((r) => Boolean(s[r]?.userId && s[r]?.at));
}

export function canFinalizeCloseout(args: { gates: unknown; signoffs: unknown; punchOpenCount: number; reconciliationWithinTolerance: boolean; boqWaived: boolean }): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!allGatesResolved(args.gates)) reasons.push("All gates must be Passed, Waived, or N/A.");
  if (args.punchOpenCount > 0) reasons.push("Punch list must have no open items.");
  if (!args.reconciliationWithinTolerance && !args.boqWaived) reasons.push(`BOQ/material variance must be within ${BOQ_VARIANCE_TOLERANCE_PCT}% or waived.`);
  if (!requiredSignoffsComplete(args.signoffs)) reasons.push("Required sign-offs are incomplete.");
  return { ok: reasons.length === 0, reasons };
}

export interface CloseoutSnapshotInput {
  project?: unknown;
  revision?: unknown;
  boq?: unknown;
  assets?: unknown;
  reconciliation?: unknown;
  punchItems?: unknown;
  handover?: unknown;
  signoffs?: unknown;
  waivers?: unknown;
  gates?: unknown;
  closeoutVersion?: number;
  version?: number;
  closedAt?: string;
  closedBy?: string | null;
}

export function buildCloseoutSnapshot(input: CloseoutSnapshotInput = {}) {
  const base = input;
  const snapshot = {
    immutable: true,
    project: base.project ?? null,
    revision: base.revision ?? null,
    boq: base.boq ?? null,
    assets: base.assets ?? [],
    reconciliation: base.reconciliation ?? {},
    punchItems: base.punchItems ?? [],
    handover: base.handover ?? null,
    signoffs: base.signoffs ?? {},
    waivers: base.waivers ?? [],
    gates: normalizeGates(base.gates),
    closeoutVersion: base.closeoutVersion ?? base.version ?? 1,
    closedAt: base.closedAt ?? new Date().toISOString(),
    closedBy: base.closedBy ?? null,
  };
  const hash = snapshotHash(snapshot);
  return { ...snapshot, snapshot, hash };
}
