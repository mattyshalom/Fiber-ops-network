import { NextResponse } from "next/server";

/**
 * Sliding-window rate limits for expensive or outward-facing actions (OTDR
 * analysis, webhook test sends and redeliveries). Sign-in has its own
 * throttle in lib/login-throttle.ts.
 *
 * In-memory, per process — correct for the single app container in
 * docker-compose.yml. Running several app instances behind a load balancer
 * needs a shared store (each instance would otherwise allow the full limit).
 */

export type RateLimitRule = { name: string; limit: number; windowMs: number };

export const RATE_LIMITS = {
  otdrUpload: { name: "otdr-upload", limit: 20, windowMs: 10 * 60_000 },
  webhookTest: { name: "webhook-test", limit: 10, windowMs: 60_000 },
  webhookRedeliver: { name: "webhook-redeliver", limit: 30, windowMs: 60_000 },
  nmsAlertTest: { name: "nms-alert-test", limit: 5, windowMs: 60_000 },
  nmsLinkCode: { name: "nms-link-code", limit: 10, windowMs: 10 * 60_000 },
  nmsDeviceTest: { name: "nms-device-test", limit: 20, windowMs: 60_000 },
  usageLinkCreate: { name: "usage-link-create", limit: 20, windowMs: 10 * 60_000 },
  usageLinkView: { name: "usage-link-view", limit: 60, windowMs: 60_000 },
  wallDisplayView: { name: "wall-display-view", limit: 30, windowMs: 60_000 },
  chatSend: { name: "chat-send", limit: 30, windowMs: 60_000 },
  chatUpload: { name: "chat-upload", limit: 40, windowMs: 10 * 60_000 },
  chatReact: { name: "chat-react", limit: 60, windowMs: 60_000 },
  chatCreate: { name: "chat-create", limit: 20, windowMs: 10 * 60_000 },
  portalCode: { name: "portal-code", limit: 10, windowMs: 10 * 60_000 },
  portalVerify: { name: "portal-verify", limit: 20, windowMs: 10 * 60_000 },
  portalAction: { name: "portal-action", limit: 20, windowMs: 10 * 60_000 },
  portalRead: { name: "portal-read", limit: 120, windowMs: 10 * 60_000 },
  portalLive: { name: "portal-live", limit: 200, windowMs: 10 * 60_000 },
  portalSpeedtest: { name: "portal-speedtest", limit: 12, windowMs: 10 * 60_000 },
  joinSubmit: { name: "join-submit", limit: 5, windowMs: 10 * 60_000 },
  joinCoverage: { name: "join-coverage", limit: 30, windowMs: 10 * 60_000 },
} satisfies Record<string, RateLimitRule>;

const hits = new Map<string, number[]>();

export type RateLimitResult = { allowed: boolean; remaining: number; retryAfterSeconds: number };

/** Record one attempt for `subject` under `rule` and say whether it is allowed. */
export function checkRateLimit(rule: RateLimitRule, subject: string, now = Date.now()): RateLimitResult {
  const key = `${rule.name}|${subject}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < rule.windowMs);
  if (recent.length >= rule.limit) {
    hits.set(key, recent);
    return { allowed: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + rule.windowMs - now) / 1000)) };
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) prune(now);
  return { allowed: true, remaining: rule.limit - recent.length, retryAfterSeconds: 0 };
}

/** 429 response, or null when the attempt is allowed. */
export function rateLimited(rule: RateLimitRule, subject: string, message: string): NextResponse | null {
  const result = checkRateLimit(rule, subject);
  if (result.allowed) return null;
  return NextResponse.json(
    { error: `${message} Try again in ${result.retryAfterSeconds} s.`, code: "RATE_LIMITED", retryAfterSeconds: result.retryAfterSeconds },
    { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds) } },
  );
}

/** Test helper: forget all recorded attempts. */
export function resetRateLimits() {
  hits.clear();
}

function prune(now: number) {
  for (const [key, times] of hits) {
    const windowMs = Object.values(RATE_LIMITS).find((r) => key.startsWith(`${r.name}|`))?.windowMs ?? 60_000;
    if (!times.some((t) => now - t < windowMs)) hits.delete(key);
  }
}
