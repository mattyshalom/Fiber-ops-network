import { describe, expect, it } from "vitest";
import {
  calculateOpticalBudget,
  DEFAULT_OPTICAL_BUDGET_CONFIG,
  parseOpticalBudgetConfig,
  type BudgetPathElement,
  type OpticalBudgetConfig,
} from "@/lib/optical-budget";

/**
 * Acceptance fixtures: every expected value below is computed by hand from the
 * stated inputs, independently of the implementation under test.
 */

const baseConfig: OpticalBudgetConfig = {
  attenuationDbPerKmByWavelengthNm: { "1310": 0.35, "1490": 0.25 },
  spliceLossDb: 0.1,
  connectorLossDb: 0.25,
  assumedConnectorPairs: 2,
  splitterLossDbByRatio: { "8": 10.7, "64": 21 },
  engineeringMarginDb: 2,
  warningMarginDb: 3,
  downstream: { wavelengthNm: 1490, transmitterPowerDbm: 3, receiverSensitivityDbm: -28, receiverOverloadDbm: -8 },
  upstream: { wavelengthNm: 1310, transmitterPowerDbm: 2, receiverSensitivityDbm: -30, receiverOverloadDbm: null },
};

const accessPath: BudgetPathElement[] = [
  { kind: "CABLE", label: "Feeder cable", lengthMeters: 2000, lengthBasis: "MEASURED" },
  { kind: "SPLICE", label: "Splice at closure 1" },
  { kind: "CABLE", label: "Distribution cable", lengthMeters: 500, lengthBasis: "INSTALLED" },
  { kind: "SPLICE", label: "Splice at closure 2" },
  { kind: "SPLICE", label: "Splice at FDT" },
  { kind: "SPLITTER", label: "FDT splitter", ratio: 8 },
];

describe("optical budget fixtures", () => {
  it("matches a hand-computed passing downstream budget", () => {
    // Fiber: (2000 + 500) m = 2.5 km × 0.25 dB/km (1490 nm) = 0.625 dB
    // Splices: 3 × 0.1 = 0.3 dB
    // Connectors: 2 pairs × 2 × 0.25 = 1.0 dB
    // Splitter 1:8 = 10.7 dB
    // Engineering margin = 2.0 dB
    // Total loss = 0.625 + 0.3 + 1.0 + 10.7 + 2.0 = 14.625 dB
    // Predicted receive = 3 − 14.625 = −11.625 dBm
    // Margin to sensitivity = −11.625 − (−28) = 16.375 dB → PASS
    const result = calculateOpticalBudget(accessPath, baseConfig, "DOWNSTREAM");
    expect(result.assessment).toBe("PASS");
    expect(result.wavelengthNm).toBe(1490);
    expect(result.cableLengthMeters).toBe(2500);
    expect(result.cableLengthBasis).toBe("INSTALLED");
    expect(result.fiberLossDb).toBe(0.625);
    expect(result.totalLossDb).toBe(14.625);
    expect(result.predictedReceiveDbm).toBe(-11.625);
    expect(result.marginToSensitivityDb).toBe(16.375);
    expect(result.missing).toEqual([]);
    expect(result.breakdown.map((line) => [line.kind, line.totalLossDb])).toEqual([
      ["FIBER", 0.625],
      ["SPLICE", 0.3],
      ["CONNECTOR", 1],
      ["SPLITTER", 10.7],
      ["MARGIN", 2],
    ]);
  });

  it("uses the upstream wavelength and limits for the same path", () => {
    // Fiber: 2.5 km × 0.35 dB/km (1310 nm) = 0.875 dB
    // Total loss = 0.875 + 0.3 + 1.0 + 10.7 + 2.0 = 14.875 dB
    // Predicted receive = 2 − 14.875 = −12.875 dBm
    // Margin = −12.875 − (−30) = 17.125 dB → PASS
    const result = calculateOpticalBudget(accessPath, baseConfig, "UPSTREAM");
    expect(result.assessment).toBe("PASS");
    expect(result.wavelengthNm).toBe(1310);
    expect(result.fiberLossDb).toBe(0.875);
    expect(result.totalLossDb).toBe(14.875);
    expect(result.predictedReceiveDbm).toBe(-12.875);
    expect(result.marginToSensitivityDb).toBe(17.125);
  });

  it("fails when the predicted receive level is below sensitivity", () => {
    // Fiber: 12 km × 0.25 = 3.0 dB; splices 6 × 0.1 = 0.6; connectors 1.0;
    // splitter 1:64 = 21.0; margin 2.0 → total 27.6 dB
    // Predicted receive = 3 − 27.6 = −24.6 dBm < −24 dBm sensitivity → FAIL
    const config: OpticalBudgetConfig = {
      ...baseConfig,
      downstream: { ...baseConfig.downstream, receiverSensitivityDbm: -24 },
    };
    const path: BudgetPathElement[] = [
      { kind: "CABLE", label: "Long feeder", lengthMeters: 12000, lengthBasis: "MEASURED" },
      ...Array.from({ length: 6 }, (_, index): BudgetPathElement => ({ kind: "SPLICE", label: `Splice ${index + 1}` })),
      { kind: "SPLITTER", label: "1:64 splitter", ratio: 64 },
    ];
    const result = calculateOpticalBudget(path, config, "DOWNSTREAM");
    expect(result.assessment).toBe("FAIL");
    expect(result.totalLossDb).toBe(27.6);
    expect(result.predictedReceiveDbm).toBe(-24.6);
    expect(result.marginToSensitivityDb).toBe(-0.6);
  });

  it("fails when the predicted receive level exceeds receiver overload", () => {
    // Fiber: 0.1 km × 0.25 = 0.025 dB; connectors 1.0; margin 2.0 → total 3.025 dB
    // Predicted receive = 3 − 3.025 = −0.025 dBm > −8 dBm overload → FAIL
    const path: BudgetPathElement[] = [
      { kind: "CABLE", label: "Short drop", lengthMeters: 100, lengthBasis: "MEASURED" },
    ];
    const result = calculateOpticalBudget(path, baseConfig, "DOWNSTREAM");
    expect(result.assessment).toBe("FAIL");
    expect(result.totalLossDb).toBe(3.025);
    expect(result.predictedReceiveDbm).toBe(-0.025);
  });

  it("is incomplete when a cable length and transmitter power are missing", () => {
    const config: OpticalBudgetConfig = {
      ...baseConfig,
      downstream: { ...baseConfig.downstream, transmitterPowerDbm: null },
    };
    const path: BudgetPathElement[] = [
      { kind: "CABLE", label: "Unmeasured cable", lengthMeters: null, lengthBasis: "UNKNOWN" },
      { kind: "SPLICE", label: "Splice" },
    ];
    const result = calculateOpticalBudget(path, config, "DOWNSTREAM");
    expect(result.assessment).toBe("INCOMPLETE");
    expect(result.missing.some((entry) => entry.includes("no length"))).toBe(true);
    expect(result.missing.some((entry) => entry.includes("transmitter power"))).toBe(true);
    expect(result.predictedReceiveDbm).toBeNull();
    expect(result.cableLengthBasis).toBe("UNKNOWN");
  });

  it("warns when cable length is estimated from map geometry", () => {
    // Fiber: 1 km × 0.25 = 0.25 dB; splice 0.1; connectors 1.0; splitter 1:8
    // 10.7; margin 2.0 → total 14.05 dB. Predicted receive = 3 − 14.05 =
    // −11.05 dBm; margin 16.95 dB, but the length basis is geodetic, so the
    // estimate is uncertain → WARNING
    const path: BudgetPathElement[] = [
      { kind: "CABLE", label: "Map-drawn cable", lengthMeters: 1000, lengthBasis: "GEODETIC" },
      { kind: "SPLICE", label: "Splice" },
      { kind: "SPLITTER", label: "FDT splitter", ratio: 8 },
    ];
    const result = calculateOpticalBudget(path, baseConfig, "DOWNSTREAM");
    expect(result.assessment).toBe("WARNING");
    expect(result.totalLossDb).toBe(14.05);
    expect(result.predictedReceiveDbm).toBe(-11.05);
    expect(result.uncertain.some((entry) => entry.includes("map geometry"))).toBe(true);
  });

  it("warns when the margin to sensitivity is below the configured warning margin", () => {
    // Same loss as the passing fixture (14.625 dB); sensitivity −14 dBm gives
    // margin = −11.625 − (−14) = 2.375 dB < 3 dB warning margin → WARNING
    const config: OpticalBudgetConfig = {
      ...baseConfig,
      downstream: { ...baseConfig.downstream, receiverSensitivityDbm: -14 },
    };
    const result = calculateOpticalBudget(accessPath, config, "DOWNSTREAM");
    expect(result.assessment).toBe("WARNING");
    expect(result.marginToSensitivityDb).toBe(2.375);
  });

  it("is incomplete when the splitter ratio has no configured loss", () => {
    const path: BudgetPathElement[] = [
      { kind: "CABLE", label: "Feeder", lengthMeters: 1000, lengthBasis: "MEASURED" },
      { kind: "SPLITTER", label: "Unconfigured splitter", ratio: 32 },
    ];
    const result = calculateOpticalBudget(path, baseConfig, "DOWNSTREAM");
    expect(result.assessment).toBe("INCOMPLETE");
    expect(result.missing.some((entry) => entry.includes("1:32"))).toBe(true);
  });

  it("is incomplete when no attenuation is configured for the wavelength", () => {
    const config: OpticalBudgetConfig = {
      ...baseConfig,
      downstream: { ...baseConfig.downstream, wavelengthNm: 1550 },
    };
    const result = calculateOpticalBudget(accessPath, config, "DOWNSTREAM");
    expect(result.assessment).toBe("INCOMPLETE");
    expect(result.missing.some((entry) => entry.includes("1550 nm"))).toBe(true);
    expect(result.fiberLossDb).toBeNull();
  });
});

describe("optical budget configuration", () => {
  it("merges a partial organization override onto the defaults", () => {
    const config = parseOpticalBudgetConfig({
      spliceLossDb: 0.2,
      downstream: { transmitterPowerDbm: 4 },
      splitterLossDbByRatio: { "8": 11 },
    });
    expect(config.spliceLossDb).toBe(0.2);
    expect(config.downstream.transmitterPowerDbm).toBe(4);
    expect(config.downstream.wavelengthNm).toBe(DEFAULT_OPTICAL_BUDGET_CONFIG.downstream.wavelengthNm);
    expect(config.splitterLossDbByRatio["8"]).toBe(11);
    expect(config.splitterLossDbByRatio["16"]).toBe(DEFAULT_OPTICAL_BUDGET_CONFIG.splitterLossDbByRatio["16"]);
    expect(config.upstream).toEqual(DEFAULT_OPTICAL_BUDGET_CONFIG.upstream);
  });

  it("falls back to defaults for invalid or absent stored values", () => {
    expect(parseOpticalBudgetConfig(null)).toEqual(DEFAULT_OPTICAL_BUDGET_CONFIG);
    expect(parseOpticalBudgetConfig("nonsense")).toEqual(DEFAULT_OPTICAL_BUDGET_CONFIG);
    expect(parseOpticalBudgetConfig({ spliceLossDb: 99 })).toEqual(DEFAULT_OPTICAL_BUDGET_CONFIG);
  });
});
