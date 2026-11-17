import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { AlarmActionError, alarmAction } from "@/lib/nms/alarms";
import { publish } from "@/lib/nms/live";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ action: z.enum(["acknowledge", "clear", "note"]), note: z.string().trim().max(1000).optional() }).strict();

/**
 * POST /api/nms/alarms/:id/actions { action: acknowledge | clear | note, note? }
 * NOC engineers and administrators. Recorded in the alarm timeline and the audit log.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Alarm not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send { action: \"acknowledge\" | \"clear\" | \"note\", note? }." }, { status: 400 });
  try {
    const alarm = await alarmAction({ organizationId: session.organizationId, alarmId: id, actorId: session.id, action: parsed.data.action, note: parsed.data.note });
    await publish([session.organizationId], "alarm");
    return NextResponse.json(alarm);
  } catch (error) {
    if (error instanceof AlarmActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
