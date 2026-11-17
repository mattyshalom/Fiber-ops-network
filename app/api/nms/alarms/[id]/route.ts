import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { alarmSelect } from "@/lib/nms/alarm-views";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** GET /api/nms/alarms/:id — the alarm, its timeline, alarms filed under it, and who was notified. */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Alarm not found." }, { status: 404 });
  const alarm = await prisma.nmsAlarm.findFirst({
    where: { id, organizationId: session.organizationId },
    select: {
      ...alarmSelect,
      events: { orderBy: { at: "asc" }, select: { id: true, kind: true, at: true, note: true, actor: { select: { displayName: true } } } },
      childAlarms: { where: { state: { not: "CLEARED" } }, select: { id: true, title: true, severity: true, deviceId: true }, orderBy: { openedAt: "asc" } },
      parentAlarm: { select: { id: true, title: true } },
      notifications: { orderBy: { createdAt: "asc" }, select: { id: true, kind: true, level: true, occurrence: true, channel: true, status: true, sentAt: true, createdAt: true, lastError: true, user: { select: { displayName: true } }, telegramChatId: true } },
    },
  });
  if (!alarm) return NextResponse.json({ error: "Alarm not found." }, { status: 404 });
  return NextResponse.json({ ...alarm, events: alarm.events.map((e) => ({ ...e, id: e.id.toString() })) });
}
