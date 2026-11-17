import { describe, expect, it } from "vitest";
import { closureDegradation, closureHealthLevel, countAtRisk, customerHealthLevel } from "@/lib/p5/map-overlay";

const closure = (band: string, pct = 50) => ({ type: "CLOSURE", properties: { closure: { degradationPct: pct, degradationBand: band } } });

describe("closureHealthLevel", () => {
  it("maps bands to overlay levels", () => {
    expect(closureHealthLevel("CLOSURE", closure("FAIL").properties)).toBe("critical");
    expect(closureHealthLevel("CLOSURE", closure("CRITICAL").properties)).toBe("critical");
    expect(closureHealthLevel("CLOSURE", closure("WARNING").properties)).toBe("high");
    expect(closureHealthLevel("CLOSURE", closure("OK").properties)).toBeNull();
  });

  it("ignores unscored closures and non-closure assets", () => {
    expect(closureHealthLevel("CLOSURE", { closure: {} })).toBeNull();
    expect(closureHealthLevel("CLOSURE", null)).toBeNull();
    expect(closureHealthLevel("FAT", closure("FAIL").properties)).toBeNull();
  });
});

describe("closureDegradation", () => {
  it("reads the stored percentage and band", () => {
    expect(closureDegradation("CLOSURE", closure("WARNING", 81.9).properties)).toEqual({ pct: 81.9, band: "WARNING" });
    expect(closureDegradation("CLOSURE", { closure: { degradationPct: "81.9", degradationBand: "WARNING" } })).toBeNull();
  });
});

describe("customerHealthLevel", () => {
  it.each([["CRITICAL", "critical"], ["HIGH", "high"], ["MEDIUM", "medium"], ["LOW", null], ["UNKNOWN", null], [null, null], [undefined, null]])(
    "%s → %s", (risk, level) => expect(customerHealthLevel(risk)).toBe(level),
  );
});

describe("countAtRisk", () => {
  const assets = [closure("FAIL"), closure("WARNING"), closure("OK"), { type: "POP", properties: {} }];
  const customers = [{ slaRiskScore: "HIGH" }, { slaRiskScore: "MEDIUM" }, { slaRiskScore: "LOW" }, { slaRiskScore: null }];

  it("counts only enabled features", () => {
    expect(countAtRisk(assets, customers, { closures: true, customers: true })).toBe(4);
    expect(countAtRisk(assets, customers, { closures: true, customers: false })).toBe(2);
    expect(countAtRisk(assets, customers, { closures: false, customers: true })).toBe(2);
    expect(countAtRisk(assets, customers, { closures: false, customers: false })).toBe(0);
  });
});
