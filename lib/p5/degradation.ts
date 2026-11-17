/**
 * Closure degradation model (docs/p5-prediction-models.md §1).
 *
 *   degradationPct = round((baseDecayYears * 100) + (spliceCount * splicePenalty) + (envFactor * envPenalty), 1)
 *
 * baseDecayYears is years since installation scaled to 0–1 (20 years → 1.0).
 * The result is clamped to 0–100. Pure: no database access.
 */

export const DEGRADATION_FULL_DECAY_YEARS = 20;
export const SPLICE_PENALTY = 0.35;
/** Per-environment-step penalty. 0 by default per the spec, so envFactor has no effect until tuned. */
export const ENV_PENALTY = 0;

/** envFactor by Asset.properties.envZone (case-insensitive). Unknown or missing zone → 1.0. */
export const ENV_FACTORS: Record<string, number> = {
  normal: 1.0,
  aerial: 1.2,
  underground: 1.5,
  coastal: 2.0,
};

export const DEGRADATION_BANDS = ["OK", "WARNING", "CRITICAL", "FAIL"] as const;
export type DegradationBand = (typeof DEGRADATION_BANDS)[number];

const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

export function envFactorFor(envZone: unknown): number {
  if (typeof envZone !== "string") return 1.0;
  return ENV_FACTORS[envZone.trim().toLowerCase()] ?? 1.0;
}

export type DegradationInput = {
  installedAt: Date;
  spliceCount: number;
  envZone?: unknown;
  now?: Date;
};

export type DegradationResult = {
  degradationPct: number;
  band: DegradationBand;
  baseDecayYears: number;
  envFactor: number;
};

export function computeDegradation({ installedAt, spliceCount, envZone, now = new Date() }: DegradationInput): DegradationResult {
  const years = Math.max(0, (now.getTime() - installedAt.getTime()) / MS_PER_YEAR);
  const baseDecayYears = Math.min(years / DEGRADATION_FULL_DECAY_YEARS, 1);
  const envFactor = envFactorFor(envZone);
  const raw = baseDecayYears * 100 + Math.max(0, spliceCount) * SPLICE_PENALTY + envFactor * ENV_PENALTY;
  const degradationPct = Math.min(100, Math.max(0, Math.round(raw * 10) / 10));
  return { degradationPct, band: degradationBand(degradationPct), baseDecayYears: Math.round(baseDecayYears * 1000) / 1000, envFactor };
}

/** UI bands from §1.3: OK < 70, WARNING < 90, CRITICAL < 98, FAIL ≥ 98. */
export function degradationBand(pct: number): DegradationBand {
  if (pct >= 98) return "FAIL";
  if (pct >= 90) return "CRITICAL";
  if (pct >= 70) return "WARNING";
  return "OK";
}

/** Install date from the closure profile, falling back to when the asset was created. */
export function closureInstalledAt(closureProfile: unknown, assetCreatedAt: Date): Date {
  const installedAt = (closureProfile as { installedAt?: unknown } | null)?.installedAt;
  if (typeof installedAt === "string" || installedAt instanceof Date) {
    const parsed = new Date(installedAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return assetCreatedAt;
}
