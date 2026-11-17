import { z } from "zod";

/**
 * Estimated optical path loss for a documented fiber path.
 *
 * Every loss, limit and assumption is configurable per organization; the
 * defaults below are typical single-mode starting points, not universal
 * GPON/XGS-PON thresholds. Results are estimates derived from recorded
 * topology and must be kept separate from measured optical power.
 */

export type OpticalDirection = "DOWNSTREAM" | "UPSTREAM";

export type OpticalDirectionConfig = {
  wavelengthNm: number;
  transmitterPowerDbm: number | null;
  receiverSensitivityDbm: number | null;
  receiverOverloadDbm: number | null;
};

export type OpticalBudgetConfig = {
  /** Fiber attenuation in dB/km keyed by wavelength in nm. */
  attenuationDbPerKmByWavelengthNm: Record<string, number>;
  /** Loss per fusion splice in dB. */
  spliceLossDb: number;
  /** Loss per connector in dB. */
  connectorLossDb: number;
  /** Assumed connector pairs per service path when not documented per path. */
  assumedConnectorPairs: number;
  /** Insertion loss in dB keyed by splitter ratio (1:N). */
  splitterLossDbByRatio: Record<string, number>;
  /** Engineering margin added to every budget in dB. */
  engineeringMarginDb: number;
  /** Margin to sensitivity below this value is reported as a warning, in dB. */
  warningMarginDb: number;
  downstream: OpticalDirectionConfig;
  upstream: OpticalDirectionConfig;
};

export const DEFAULT_OPTICAL_BUDGET_CONFIG: OpticalBudgetConfig = {
  attenuationDbPerKmByWavelengthNm: { "1270": 0.36, "1310": 0.35, "1490": 0.25, "1550": 0.2, "1577": 0.2 },
  spliceLossDb: 0.1,
  connectorLossDb: 0.25,
  assumedConnectorPairs: 2,
  splitterLossDbByRatio: { "2": 3.8, "4": 7.4, "8": 10.7, "16": 14.1, "32": 17.7, "64": 21 },
  engineeringMarginDb: 2,
  warningMarginDb: 3,
  downstream: { wavelengthNm: 1490, transmitterPowerDbm: null, receiverSensitivityDbm: null, receiverOverloadDbm: null },
  upstream: { wavelengthNm: 1310, transmitterPowerDbm: null, receiverSensitivityDbm: null, receiverOverloadDbm: null },
};

const directionSchema = z.object({
  wavelengthNm: z.number().int().min(800).max(1700),
  transmitterPowerDbm: z.number().min(-40).max(40).nullable(),
  receiverSensitivityDbm: z.number().min(-60).max(0).nullable(),
  receiverOverloadDbm: z.number().min(-40).max(20).nullable(),
});

const lossTableSchema = z.record(z.string(), z.number().min(0).max(40));

export const opticalBudgetConfigSchema = z.object({
  attenuationDbPerKmByWavelengthNm: lossTableSchema,
  spliceLossDb: z.number().min(0).max(5),
  connectorLossDb: z.number().min(0).max(5),
  assumedConnectorPairs: z.number().int().min(0).max(20),
  splitterLossDbByRatio: lossTableSchema,
  engineeringMarginDb: z.number().min(0).max(20),
  warningMarginDb: z.number().min(0).max(20),
  downstream: directionSchema,
  upstream: directionSchema,
});

const opticalBudgetOverrideSchema = opticalBudgetConfigSchema
  .omit({ downstream: true, upstream: true })
  .partial()
  .extend({ downstream: directionSchema.partial().optional(), upstream: directionSchema.partial().optional() });

/** Merges a stored partial override onto the defaults; invalid values are rejected. */
export function parseOpticalBudgetConfig(stored: unknown): OpticalBudgetConfig {
  if (stored === null || stored === undefined || typeof stored !== "object") return DEFAULT_OPTICAL_BUDGET_CONFIG;
  const parsed = opticalBudgetOverrideSchema.safeParse(stored);
  if (!parsed.success) return DEFAULT_OPTICAL_BUDGET_CONFIG;
  const override = parsed.data;
  return {
    ...DEFAULT_OPTICAL_BUDGET_CONFIG,
    ...override,
    attenuationDbPerKmByWavelengthNm: {
      ...DEFAULT_OPTICAL_BUDGET_CONFIG.attenuationDbPerKmByWavelengthNm,
      ...override.attenuationDbPerKmByWavelengthNm,
    },
    splitterLossDbByRatio: {
      ...DEFAULT_OPTICAL_BUDGET_CONFIG.splitterLossDbByRatio,
      ...override.splitterLossDbByRatio,
    },
    downstream: { ...DEFAULT_OPTICAL_BUDGET_CONFIG.downstream, ...override.downstream },
    upstream: { ...DEFAULT_OPTICAL_BUDGET_CONFIG.upstream, ...override.upstream },
  };
}

export type CableLengthBasis = "MEASURED" | "INSTALLED" | "GEODETIC" | "UNKNOWN";

export type BudgetPathElement =
  | { kind: "CABLE"; label: string; lengthMeters: number | null; lengthBasis: CableLengthBasis }
  | { kind: "SPLICE"; label: string }
  | { kind: "SPLITTER"; label: string; ratio: number }
  | { kind: "OTHER"; label: string; lossDb: number };

export type BudgetAssessment = "PASS" | "WARNING" | "FAIL" | "INCOMPLETE";

export type BudgetBreakdownLine = {
  kind: "FIBER" | "SPLICE" | "CONNECTOR" | "SPLITTER" | "OTHER" | "MARGIN";
  label: string;
  quantity: number | null;
  unitLossDb: number | null;
  totalLossDb: number;
  uncertain: boolean;
};

export type OpticalBudgetResult = {
  direction: OpticalDirection;
  wavelengthNm: number;
  assessment: BudgetAssessment;
  breakdown: BudgetBreakdownLine[];
  cableLengthMeters: number;
  cableLengthBasis: CableLengthBasis;
  fiberLossDb: number | null;
  totalLossDb: number;
  engineeringMarginDb: number;
  transmitterPowerDbm: number | null;
  predictedReceiveDbm: number | null;
  receiverSensitivityDbm: number | null;
  marginToSensitivityDb: number | null;
  receiverOverloadDbm: number | null;
  /** Inputs that prevent a complete estimate; forces an INCOMPLETE assessment. */
  missing: string[];
  /** Estimated inputs that downgrade the assessment to WARNING. */
  uncertain: string[];
  /** Configured assumptions shown for transparency; do not affect the assessment. */
  assumptions: string[];
};

const round = (value: number) => Math.round(value * 1000) / 1000;

const BASIS_RANK: Record<CableLengthBasis, number> = { MEASURED: 0, INSTALLED: 1, GEODETIC: 2, UNKNOWN: 3 };

export function calculateOpticalBudget(
  path: BudgetPathElement[],
  config: OpticalBudgetConfig,
  direction: OpticalDirection,
): OpticalBudgetResult {
  const directionConfig = direction === "DOWNSTREAM" ? config.downstream : config.upstream;
  const missing: string[] = [];
  const uncertain: string[] = [];
  const assumptions: string[] = [];
  const breakdown: BudgetBreakdownLine[] = [];
  const directionLabel = direction === "DOWNSTREAM" ? "Downstream" : "Upstream";

  const cables = path.filter((element): element is Extract<BudgetPathElement, { kind: "CABLE" }> => element.kind === "CABLE");
  const cableLengthMeters = cables.reduce((total, cable) => total + (cable.lengthMeters ?? 0), 0);
  const cableLengthBasis = cables.reduce<CableLengthBasis>(
    (worst, cable) => (BASIS_RANK[cable.lengthBasis] > BASIS_RANK[worst] ? cable.lengthBasis : worst),
    "MEASURED",
  );
  for (const cable of cables) {
    if (cable.lengthMeters === null) missing.push(`${cable.label}: no length is recorded or derivable from map geometry.`);
    else if (cable.lengthBasis === "GEODETIC") uncertain.push(`${cable.label}: length is estimated from map geometry, not installed or measured length.`);
  }

  const attenuation = config.attenuationDbPerKmByWavelengthNm[String(directionConfig.wavelengthNm)];
  let fiberLossDb: number | null = null;
  if (attenuation === undefined) {
    missing.push(`No fiber attenuation is configured for ${directionConfig.wavelengthNm} nm (${directionLabel.toLowerCase()} wavelength).`);
  } else {
    fiberLossDb = (cableLengthMeters / 1000) * attenuation;
    breakdown.push({
      kind: "FIBER",
      label: `Fiber · ${round(cableLengthMeters / 1000)} km @ ${directionConfig.wavelengthNm} nm`,
      quantity: round(cableLengthMeters / 1000),
      unitLossDb: attenuation,
      totalLossDb: round(fiberLossDb),
      uncertain: cableLengthBasis === "GEODETIC" || cableLengthBasis === "UNKNOWN",
    });
  }

  const splices = path.filter((element) => element.kind === "SPLICE");
  if (splices.length > 0) {
    breakdown.push({
      kind: "SPLICE",
      label: `Splices × ${splices.length}`,
      quantity: splices.length,
      unitLossDb: config.spliceLossDb,
      totalLossDb: round(splices.length * config.spliceLossDb),
      uncertain: false,
    });
  }

  if (config.assumedConnectorPairs > 0) {
    const connectorCount = config.assumedConnectorPairs * 2;
    breakdown.push({
      kind: "CONNECTOR",
      label: `Connectors × ${connectorCount} (assumed ${config.assumedConnectorPairs} pairs)`,
      quantity: connectorCount,
      unitLossDb: config.connectorLossDb,
      totalLossDb: round(connectorCount * config.connectorLossDb),
      uncertain: true,
    });
    assumptions.push(`Connector count is a configured assumption (${config.assumedConnectorPairs} pairs), not documented per path.`);
  }

  for (const element of path) {
    if (element.kind === "SPLITTER") {
      const loss = config.splitterLossDbByRatio[String(element.ratio)];
      if (loss === undefined) {
        missing.push(`${element.label}: no insertion loss is configured for a 1:${element.ratio} splitter.`);
      } else {
        breakdown.push({
          kind: "SPLITTER",
          label: element.label,
          quantity: 1,
          unitLossDb: loss,
          totalLossDb: round(loss),
          uncertain: false,
        });
      }
    } else if (element.kind === "OTHER") {
      breakdown.push({
        kind: "OTHER",
        label: element.label,
        quantity: 1,
        unitLossDb: element.lossDb,
        totalLossDb: round(element.lossDb),
        uncertain: false,
      });
    }
  }

  breakdown.push({
    kind: "MARGIN",
    label: "Engineering margin",
    quantity: 1,
    unitLossDb: config.engineeringMarginDb,
    totalLossDb: round(config.engineeringMarginDb),
    uncertain: false,
  });

  const totalLossDb = round(breakdown.reduce((total, line) => total + line.totalLossDb, 0));

  if (directionConfig.transmitterPowerDbm === null) missing.push(`${directionLabel} transmitter power is not configured.`);
  if (directionConfig.receiverSensitivityDbm === null) missing.push(`${directionLabel} receiver sensitivity is not configured.`);

  const predictedReceiveDbm = directionConfig.transmitterPowerDbm === null ? null : round(directionConfig.transmitterPowerDbm - totalLossDb);
  const marginToSensitivityDb = predictedReceiveDbm === null || directionConfig.receiverSensitivityDbm === null
    ? null
    : round(predictedReceiveDbm - directionConfig.receiverSensitivityDbm);

  let assessment: BudgetAssessment;
  if (missing.length > 0) {
    assessment = "INCOMPLETE";
  } else if (
    (predictedReceiveDbm !== null && directionConfig.receiverSensitivityDbm !== null && predictedReceiveDbm < directionConfig.receiverSensitivityDbm)
    || (predictedReceiveDbm !== null && directionConfig.receiverOverloadDbm !== null && predictedReceiveDbm > directionConfig.receiverOverloadDbm)
  ) {
    assessment = "FAIL";
  } else if ((marginToSensitivityDb !== null && marginToSensitivityDb < config.warningMarginDb) || uncertain.length > 0) {
    assessment = "WARNING";
  } else {
    assessment = "PASS";
  }

  return {
    direction,
    wavelengthNm: directionConfig.wavelengthNm,
    assessment,
    breakdown,
    cableLengthMeters: round(cableLengthMeters),
    cableLengthBasis,
    fiberLossDb: fiberLossDb === null ? null : round(fiberLossDb),
    totalLossDb,
    engineeringMarginDb: config.engineeringMarginDb,
    transmitterPowerDbm: directionConfig.transmitterPowerDbm,
    predictedReceiveDbm,
    receiverSensitivityDbm: directionConfig.receiverSensitivityDbm,
    marginToSensitivityDb,
    receiverOverloadDbm: directionConfig.receiverOverloadDbm,
    missing,
    uncertain,
    assumptions,
  };
}
