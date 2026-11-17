import { describe, it, expect } from "vitest";
import {
  allGatesResolved,
  reconciliationVariancePct,
  canWaiveGateAction,
  requiredSignoffsComplete,
  canFinalizeCloseout,
  buildCloseoutSnapshot,
  normalizeGates,
  BOQ_VARIANCE_TOLERANCE_PCT,
} from "./closeout";

describe("closeout", () => {
  it("all gates resolved (gates map)", () => {
    const gates = { asBuilt: { status: "PASSED" }, boqReconciliation: { status: "WAIVED" }, punchList: { status: "NA" }, handover: { status: "PASSED" }, signOff: { status: "PASSED" } };
    expect(allGatesResolved(gates)).toBe(true);
  });

  it("blocks finalize when punch open or signoffs missing", () => {
    const gates = normalizeGates({ asBuilt: { status: "PASSED" }, boqReconciliation: { status: "PASSED" }, punchList: { status: "PASSED" }, handover: { status: "PASSED" }, signOff: { status: "PASSED" } });
    expect(canFinalizeCloseout({ gates, signoffs: {}, punchOpenCount: 1, reconciliationWithinTolerance: true, boqWaived: false }).ok).toBe(false);
    expect(requiredSignoffsComplete({})).toBe(false);
  });

  it("variance and tolerance 5%", () => {
    expect(reconciliationVariancePct(100, 105)).toBe(5);
    expect(BOQ_VARIANCE_TOLERANCE_PCT).toBe(5);
  });

  it("waive SoD", () => {
    expect(canWaiveGateAction({ actorId: "u1", approverId: "u1" }).ok).toBe(false);
    expect(canWaiveGateAction({ actorId: "u1", gateOwnerId: "u1" }).ok).toBe(false);
    expect(canWaiveGateAction({ actorId: "u1", approverId: "u2" }).ok).toBe(true);
  });

  it("builds immutable snapshot with hash", () => {
    const { snapshot, hash } = buildCloseoutSnapshot({
      project: { id: "p1" }, revision: null, boq: null, assets: [], reconciliation: {}, punchItems: [], handover: null, signoffs: {}, waivers: [], gates: normalizeGates({}), closeoutVersion: 2, closedAt: "2026-01-01T00:00:00.000Z", closedBy: "u1",
    });
    expect(snapshot.immutable).toBe(true);
    expect(typeof hash).toBe("string");
    expect(hash.length).toBeGreaterThan(10);
  });
});