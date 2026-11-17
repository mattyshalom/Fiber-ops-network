import type { OpticalBudgetResult } from "@/lib/optical-budget";

/**
 * Customer SLA risk forecast (docs/p5-prediction-models.md §2).
 *
 * Uses the same optical budget as the connection-trace screen. The margin is
 * predicted receive power minus receiver sensitivity (positive = headroom).
 * Over the horizon, environmental drift reduces the margin (§2.2).
 *
 * Bands (on the drift-adjusted margin, worst of downstream and upstream):
 *   CRITICAL  margin < 0                         — predicted below receiver sensitivity
 *   HIGH      0 ≤ margin < warningMarginDb       — same threshold the trace screen marks WARNING
 *   MEDIUM    warningMarginDb ≤ margin < warningMarginDb + MEDIUM_BAND_DB
 *   LOW       margin ≥ warningMarginDb + MEDIUM_BAND_DB
 *   UNKNOWN   no complete budget (path not traced, lengths or optics not configured)
 *
 * Note: §2.3 of the spec states bands that would rate a customer *below*
 * sensitivity as LOW; these bands replace them. Pure: no database access.
 */

export const SLA_RISK_LEVELS = ["LOW", "MEDIUM", "HIGH", "CRITICAL", "UNKNOWN"] as const;
export type SlaRisk = (typeof SLA_RISK_LEVELS)[number];

export const SLA_HORIZONS_DAYS = [30, 60, 90] as const;
export type SlaHorizonDays = (typeof SLA_HORIZONS_DAYS)[number];

/** Environmental drift subtracted from the margin per horizon (§2.2). */
export const HORIZON_DRIFT_DB: Record<SlaHorizonDays, number> = { 30: 0, 60: 0.5, 90: 1.2 };

/** Width of the MEDIUM band above the warning margin, in dB. */
export const MEDIUM_BAND_DB = 2;

export function parseHorizonDays(value: unknown, fallback: SlaHorizonDays = 90): SlaHorizonDays {
  const n = Number(value);
  return (SLA_HORIZONS_DAYS as readonly number[]).includes(n) ? (n as SlaHorizonDays) : fallback;
}

export function riskFromMargin(marginDb: number | null, warningMarginDb: number): SlaRisk {
  if (marginDb === null || !Number.isFinite(marginDb)) return "UNKNOWN";
  if (marginDb < 0) return "CRITICAL";
  if (marginDb < warningMarginDb) return "HIGH";
  if (marginDb < warningMarginDb + MEDIUM_BAND_DB) return "MEDIUM";
  return "LOW";
}

export type SlaForecast = {
  risk: SlaRisk;
  /** Worst current margin across directions, dB (null when unknown). */
  marginDb: number | null;
  /** marginDb after horizon drift, dB. */
  forecastMarginDb: number | null;
  horizonDays: SlaHorizonDays;
};

type BudgetLike = Pick<OpticalBudgetResult, "assessment" | "marginToSensitivityDb">;

export function forecastSlaRisk(
  budgets: BudgetLike[],
  horizonDays: SlaHorizonDays,
  warningMarginDb: number,
): SlaForecast {
  const complete = budgets.length > 0 && budgets.every((b) => b.assessment !== "INCOMPLETE" && typeof b.marginToSensitivityDb === "number");
  if (!complete) return { risk: "UNKNOWN", marginDb: null, forecastMarginDb: null, horizonDays };
  const marginDb = Math.min(...budgets.map((b) => b.marginToSensitivityDb as number));
  const forecastMarginDb = Math.round((marginDb - HORIZON_DRIFT_DB[horizonDays]) * 1000) / 1000;
  return { risk: riskFromMargin(forecastMarginDb, warningMarginDb), marginDb, forecastMarginDb, horizonDays };
}

const RISK_ORDER: Record<SlaRisk, number> = { UNKNOWN: 0, LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };

/** Worst of several forecasts (a customer may have more than one served port). Known risks beat UNKNOWN. */
export function worstForecast(forecasts: SlaForecast[], horizonDays: SlaHorizonDays): SlaForecast {
  if (!forecasts.length) return { risk: "UNKNOWN", marginDb: null, forecastMarginDb: null, horizonDays };
  return forecasts.reduce((worst, f) => (RISK_ORDER[f.risk] > RISK_ORDER[worst.risk] ? f : worst));
}
