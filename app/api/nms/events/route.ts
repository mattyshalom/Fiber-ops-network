import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/nms/events?after=<cursor> — alarm timeline entries after a cursor,
 * oldest first (max 200), each with the alarm as it is now. Without `after`
 * it returns only the current cursor, so a browser starts from "now".
 * The alert watcher (app/nms-alert-watcher.tsx) follows this feed.
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const afterText = new URL(request.url).searchParams.get("after");
  const organizationId = session.organizationId;
  if (!afterText) {
    const latest = await prisma.nmsAlarmEvent.findFirst({ where: { organizationId }, orderBy: { id: "desc" }, select: { id: true } });
    return NextResponse.json({ cursor: (latest?.id ?? BigInt(0)).toString(), events: [] });
  }
  if (!/^\d{1,19}$/.test(afterText)) return NextResponse.json({ error: "after must be a cursor from a previous response." }, { status: 400 });
  const events = await prisma.nmsAlarmEvent.findMany({
    where: { organizationId, id: { gt: BigInt(afterText) } },
    orderBy: { id: "asc" },
    take: 200,
    select: {
      id: true, kind: true, at: true, note: true,
      actor: { select: { displayName: true } },
      alarm: { select: { id: true, type: true, severity: true, state: true, title: true, detail: true, openedAt: true, clearedAt: true, suppressedReason: true, deviceId: true, interfaceId: true, occurrences: true } },
    },
  });
  const cursor = events.length ? events[events.length - 1].id.toString() : afterText;
  return NextResponse.json({ cursor, events: events.map((e) => ({ ...e, id: e.id.toString() })) });
}
