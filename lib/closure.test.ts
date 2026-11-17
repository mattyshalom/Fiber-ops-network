import { describe, it, expect } from "vitest";
import { utilizationPct, utilizationLevel, isOverdue, normalizeClosureProfile, CLOSURE_INSPECTION_CADENCE_DAYS } from "./closure";

describe("closure", () => {
  it("utilization and thresholds (80/95)", () => {
    expect(utilizationPct(8, 10)).toBe(80);
    expect(utilizationPct(0, 0)).toBeNull();
    expect(utilizationLevel(95)).toBe("critical");
    expect(utilizationLevel(80)).toBe("warn");
    expect(utilizationLevel(79.9)).toBe("ok");
    expect(utilizationLevel(null)).toBe("ok");
  });
  it("overdue by last inspected + cadence (compat)", () => {
    const past = new Date(Date.now() - 200 * 86400000);
    expect(isOverdue(past, 180)).toBe(true);
  });
  it("defaults profile and cadence 180", () => {
    const p = normalizeClosureProfile({});
    expect(p.inspectionCadenceDays).toBe(CLOSURE_INSPECTION_CADENCE_DAYS);
    expect(p.spliceCapacity).toBe(0);
    expect(p.closureType).toBe("CUSTOM");
  });
});