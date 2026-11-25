import { NextResponse } from "next/server";
import { ANALYTICS_HOURS, availabilityTrend, performanceComparison, portErrors, recentEvents, recentPortChanges, trafficLeaders } from "@/lib/nms/analytics";
import { requireNms } from "@/lib/nms/api";

/**
 * GET /api/nms/analytics?hours=1|6|24|168|720 — network-wide comparisons and leaders (docs/p12-noc.md N3):
 * response time / loss / jitter per device, traffic leaders, ports with errors, port state changes, the
 * alarm timeline and network availability per day (last 30 days).
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const asked = Number(new URL(request.url).searchParams.get("hours") ?? 24);
  const hours = (ANALYTICS_HOURS as readonly number[]).includes(asked) ? asked : 24;
  const org = session.organizationId;
  const now = new Date();
  const [performance, traffic, errors, changes, events, availability] = await Promise.all([
    performanceComparison(org, hours, now), trafficLeaders(org, hours, now), portErrors(org, hours, now),
    recentPortChanges(org, hours, now), recentEvents(org), availabilityTrend(org, 30, now),
  ]);
  return NextResponse.json({ hours, at: now.toISOString(), performance, traffic, errors, changes, events, availability }, { headers: { "Cache-Control": "no-store" } });
}
