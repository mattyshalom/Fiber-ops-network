import { NextResponse } from "next/server";
import { flags } from "@/lib/feature-flags";
import { checkRateLimit, type RateLimitRule } from "@/lib/rate-limit";

/** Shared checks for the customer page's API (docs/p9-billing.md §17). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const clientIp = (request: Request) => (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";

export function portalGuard(request: Request, orgId: string, rule: RateLimitRule): NextResponse | null {
  if (!flags.billing || !UUID.test(orgId)) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const limit = checkRateLimit(rule, `${orgId}|${clientIp(request)}`);
  if (!limit.allowed) return NextResponse.json({ error: `Too many attempts. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minute(s).` }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  return null;
}
