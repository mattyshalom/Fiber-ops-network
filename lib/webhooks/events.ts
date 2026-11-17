/**
 * Outbound webhook events (docs/p5-api-ecosystem.md §2), with the rules for
 * when each one fires. Pure.
 */

export const WEBHOOK_EVENTS = [
  "degradation.thresholdCrossed",
  "sla.riskElevated",
  "otdr.faultDetected",
  "project.closeoutReady",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/** Sent only by the "Send test" button; every subscription receives it. */
export const TEST_EVENT = "webhook.test";

export const WEBHOOK_EVENT_LABELS: Record<WebhookEvent, string> = {
  "degradation.thresholdCrossed": "A closure's degradation moves into a worse band (Warning, Critical, Fail)",
  "sla.riskElevated": "A customer's SLA risk increases (Low → Medium → High → Critical)",
  "otdr.faultDetected": "An uploaded OTDR trace finds faults",
  "project.closeoutReady": "A project's closeout has every gate resolved and all sign-offs",
};

export type WebhookPayload = {
  /** Delivery-independent event id: receivers deduplicate on it. */
  id: string;
  event: WebhookEvent | typeof TEST_EVENT;
  organizationId: string;
  createdAt: string;
  data: Record<string, unknown>;
};

// ---------------------------------------------------------------------------
// Retry schedule (§2.3): 5 attempts in total, then FAILED.
// ---------------------------------------------------------------------------

export const MAX_DELIVERY_ATTEMPTS = 5;
/** Delay after a failed attempt n (1-based) before attempt n+1. */
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000, 120_000, 600_000];

export function nextRetryDelayMs(failedAttempt: number): number | null {
  if (failedAttempt >= MAX_DELIVERY_ATTEMPTS) return null;
  return RETRY_DELAYS_MS[Math.max(0, failedAttempt - 1)] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
}

// ---------------------------------------------------------------------------
// When events fire
// ---------------------------------------------------------------------------

const BAND_RANK: Record<string, number> = { OK: 0, WARNING: 1, CRITICAL: 2, FAIL: 3 };

/** Degradation crossed into a worse band at or above WARNING. A first score counts as crossing from OK. */
export function degradationCrossed(previousBand: unknown, nextBand: string): boolean {
  const before = typeof previousBand === "string" && previousBand in BAND_RANK ? BAND_RANK[previousBand] : 0;
  const after = BAND_RANK[nextBand] ?? 0;
  return after >= BAND_RANK.WARNING && after > before;
}

const RISK_RANK: Record<string, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

/**
 * Risk went up between two known levels. UNKNOWN (no complete path) is not a
 * level, so becoming assessable is not an "elevation".
 */
export function riskElevated(previousRisk: string, nextRisk: string): boolean {
  return previousRisk in RISK_RANK && nextRisk in RISK_RANK && RISK_RANK[nextRisk] > RISK_RANK[previousRisk];
}

/** Fires once: when an update turns a not-ready closeout into a ready one. */
export function closeoutBecameReady(readyBefore: boolean, readyAfter: boolean): boolean {
  return !readyBefore && readyAfter;
}
