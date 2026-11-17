/**
 * Map overlay classification for P5 predictions. Pure: shared by the map
 * canvas (ring colours), the layer panel (counts) and unit tests.
 *
 *   critical — closure CRITICAL/FAIL, customer CRITICAL
 *   high     — closure WARNING,       customer HIGH
 *   medium   —                        customer MEDIUM
 * Healthy, unscored and UNKNOWN items get no overlay.
 */

export type HealthLevel = "critical" | "high" | "medium";
export type PredictiveHealthFlags = { closures: boolean; customers: boolean };

export const HEALTH_LEVEL_LABELS: Record<HealthLevel, string> = {
  critical: "Critical / failing",
  high: "High risk / warning",
  medium: "Medium risk",
};

export function closureDegradation(type: string, properties: unknown): { pct: number; band: string } | null {
  if (type !== "CLOSURE") return null;
  const closure = (properties as { closure?: { degradationPct?: unknown; degradationBand?: unknown } } | null)?.closure;
  if (typeof closure?.degradationPct !== "number" || typeof closure.degradationBand !== "string") return null;
  return { pct: closure.degradationPct, band: closure.degradationBand };
}

export function closureHealthLevel(type: string, properties: unknown): HealthLevel | null {
  const band = closureDegradation(type, properties)?.band;
  if (band === "CRITICAL" || band === "FAIL") return "critical";
  if (band === "WARNING") return "high";
  return null;
}

export function customerHealthLevel(risk: string | null | undefined): HealthLevel | null {
  if (risk === "CRITICAL") return "critical";
  if (risk === "HIGH") return "high";
  if (risk === "MEDIUM") return "medium";
  return null;
}

export function countAtRisk(
  assets: Array<{ type: string; properties: unknown }>,
  customers: Array<{ slaRiskScore?: string | null }>,
  flags: PredictiveHealthFlags,
): number {
  const closures = flags.closures ? assets.filter((a) => closureHealthLevel(a.type, a.properties)).length : 0;
  const atRiskCustomers = flags.customers ? customers.filter((c) => customerHealthLevel(c.slaRiskScore)).length : 0;
  return closures + atRiskCustomers;
}
