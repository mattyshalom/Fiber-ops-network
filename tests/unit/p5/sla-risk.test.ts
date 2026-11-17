import { describe, expect, it } from "vitest";
import { calculateOpticalBudget, type BudgetPathElement, type OpticalBudgetConfig } from "@/lib/optical-budget";
import { forecastSlaRisk, parseHorizonDays, riskFromMargin, worstForecast } from "@/lib/p5/sla-risk";

describe("riskFromMargin (warning margin 3 dB)", () => {
  it.each([
    [-0.1, "CRITICAL"], // below receiver sensitivity: predicted outage
    [0, "HIGH"],
    [2.9, "HIGH"],
    [3, "MEDIUM"],
    [4.9, "MEDIUM"],
    [5, "LOW"],
    [12, "LOW"],
  ])("margin %s dB → %s", (margin, risk) => {
    expect(riskFromMargin(margin, 3)).toBe(risk);
  });

  it("is UNKNOWN without a margin", () => {
    expect(riskFromMargin(null, 3)).toBe("UNKNOWN");
    expect(riskFromMargin(Number.NaN, 3)).toBe("UNKNOWN");
  });
});

describe("forecastSlaRisk", () => {
  const ok = (margin: number) => ({ assessment: "PASS" as const, marginToSensitivityDb: margin });

  it("uses the worse direction and subtracts horizon drift", () => {
    // worst = 5.4; 90-day drift 1.2 → 4.2 → MEDIUM
    expect(forecastSlaRisk([ok(8), ok(5.4)], 90, 3)).toEqual({ risk: "MEDIUM", marginDb: 5.4, forecastMarginDb: 4.2, horizonDays: 90 });
    // same path, 30-day horizon has no drift → 5.4 → LOW
    expect(forecastSlaRisk([ok(8), ok(5.4)], 30, 3).risk).toBe("LOW");
    // 60-day drift 0.5: 3.4 → 2.9 → HIGH
    expect(forecastSlaRisk([ok(3.4)], 60, 3)).toMatchObject({ risk: "HIGH", forecastMarginDb: 2.9 });
  });

  it("drift can push a passing path below sensitivity", () => {
    expect(forecastSlaRisk([ok(1)], 90, 3)).toMatchObject({ risk: "CRITICAL", forecastMarginDb: -0.2 });
  });

  it("is UNKNOWN when any budget is incomplete or there are none", () => {
    expect(forecastSlaRisk([ok(10), { assessment: "INCOMPLETE", marginToSensitivityDb: null }], 30, 3).risk).toBe("UNKNOWN");
    expect(forecastSlaRisk([], 30, 3).risk).toBe("UNKNOWN");
  });

  it("works end-to-end with the optical budget calculator", () => {
    const config: OpticalBudgetConfig = {
      attenuationDbPerKmByWavelengthNm: { "1310": 0.35, "1490": 0.25 },
      spliceLossDb: 0.1,
      connectorLossDb: 0.25,
      assumedConnectorPairs: 2,
      splitterLossDbByRatio: { "32": 17.7 },
      engineeringMarginDb: 2,
      warningMarginDb: 3,
      downstream: { wavelengthNm: 1490, transmitterPowerDbm: 3, receiverSensitivityDbm: -28, receiverOverloadDbm: null },
      upstream: { wavelengthNm: 1310, transmitterPowerDbm: 2, receiverSensitivityDbm: -30, receiverOverloadDbm: null },
    };
    const path: BudgetPathElement[] = [
      { kind: "CABLE", label: "Feeder", lengthMeters: 4000, lengthBasis: "MEASURED" },
      { kind: "SPLICE", label: "Splice" },
      { kind: "SPLITTER", label: "1:32", ratio: 32 },
    ];
    // 2 connector pairs = 4 connectors × 0.25 = 1.0 dB
    // Downstream loss: 4 km × 0.25 = 1.0 + splice 0.1 + connectors 1.0 + splitter 17.7 + margin 2 = 21.8
    //   predicted 3 − 21.8 = −18.8; margin to −28 = 9.2
    // Upstream loss:   4 km × 0.35 = 1.4 + 0.1 + 1.0 + 17.7 + 2 = 22.2
    //   predicted 2 − 22.2 = −20.2; margin to −30 = 9.8
    // Worst = 9.2; 90-day drift 1.2 → 8.0 → LOW
    const budgets = [calculateOpticalBudget(path, config, "DOWNSTREAM"), calculateOpticalBudget(path, config, "UPSTREAM")];
    const forecast = forecastSlaRisk(budgets, 90, config.warningMarginDb);
    expect(forecast.marginDb).toBeCloseTo(9.2, 3);
    expect(forecast.forecastMarginDb).toBeCloseTo(8.0, 3);
    expect(forecast.risk).toBe("LOW");
  });
});

describe("worstForecast", () => {
  const f = (risk: "LOW" | "HIGH" | "UNKNOWN") => ({ risk, marginDb: null, forecastMarginDb: null, horizonDays: 90 as const });
  it("picks the worst known risk and prefers known over UNKNOWN", () => {
    expect(worstForecast([f("LOW"), f("HIGH"), f("UNKNOWN")], 90).risk).toBe("HIGH");
    expect(worstForecast([f("UNKNOWN"), f("LOW")], 90).risk).toBe("LOW");
    expect(worstForecast([], 90).risk).toBe("UNKNOWN");
  });
});

describe("parseHorizonDays", () => {
  it("accepts 30/60/90 only", () => {
    expect(parseHorizonDays("60")).toBe(60);
    expect(parseHorizonDays(45)).toBe(90);
    expect(parseHorizonDays(undefined, 30)).toBe(30);
  });
});
