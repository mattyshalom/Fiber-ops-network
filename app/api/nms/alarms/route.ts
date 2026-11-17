import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { alarmSelect, SEVERITY_ORDER } from "@/lib/nms/alarm-views";
import { prisma } from "@/lib/prisma";

const querySchema = z.object({
  view: z.enum(["active", "history"]).default("active"),
  deviceId: z.string().regex(UUID).optional(),
  days: z.coerce.number().int().min(1).max(90).default(7),
});

/**
 * GET /api/nms/alarms?view=active|history&deviceId=&days=7
 * active: every alarm not yet cleared, most severe and oldest first, with
 *         counts per severity (announced alarms only) and suppressed totals.
 * history: alarms opened or cleared in the last `days`, newest first (max 500).
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Use view=active|history, an optional deviceId and days 1–90." }, { status: 400 });
  const { view, deviceId, days } = parsed.data;
  const organizationId = session.organizationId;

  if (view === "active") {
    const alarms = await prisma.nmsAlarm.findMany({ where: { organizationId, state: { not: "CLEARED" }, ...(deviceId ? { deviceId } : {}) }, select: alarmSelect });
    alarms.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.openedAt.getTime() - b.openedAt.getTime());
    const counts = { CRITICAL: 0, MAJOR: 0, MINOR: 0, WARNING: 0 };
    let suppressed = 0; let unacknowledged = 0;
    for (const a of alarms) {
      if (a.suppressedReason) { suppressed += 1; continue; }
      counts[a.severity] += 1;
      if (a.state === "OPEN") unacknowledged += 1;
    }
    return NextResponse.json({ view, counts, suppressed, unacknowledged, alarms });
  }

  const since = new Date(Date.now() - days * 86_400_000);
  const alarms = await prisma.nmsAlarm.findMany({
    where: { organizationId, ...(deviceId ? { deviceId } : {}), OR: [{ openedAt: { gte: since } }, { clearedAt: { gte: since } }] },
    select: alarmSelect,
    orderBy: { openedAt: "desc" },
    take: 500,
  });
  return NextResponse.json({ view, days, alarms });
}
