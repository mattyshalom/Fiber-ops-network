import { describe, it, expect } from "vitest";
import { canTransitionReadiness, capacityUtilization, checklistComplete, defaultChecklistInstance, POP_SITE_TYPES } from "./pop";

describe("pop", () => {
  it("blocks commission without checklist complete", () => {
    const r = canTransitionReadiness("INSTALLED", "COMMISSIONED", [{ id: "1", label: "x", required: true, status: "PENDING" }]);
    expect(r.ok).toBe(false);
  });
  it("allows commission when checklist done/na", () => {
    const r = canTransitionReadiness("INSTALLED", "COMMISSIONED", [{ id: "1", label: "x", required: true, status: "DONE" }]);
    expect(r.ok).toBe(true);
  });
  it("must advance one step", () => {
    expect(canTransitionReadiness("PLANNED", "COMMISSIONED", []).ok).toBe(false);
  });
  it("capacity util", () => {
    expect(capacityUtilization(5, 10)).toBe(50);
    expect(capacityUtilization(0, 0)).toBeNull();
  });
  it("checklist complete helper and defaults", () => {
    expect(checklistComplete([{ id: "1", label: "x", required: true, status: "NA" }])).toBe(true);
    expect(defaultChecklistInstance().length).toBeGreaterThan(0);
    expect(POP_SITE_TYPES).toContain("CABINET");
  });
});