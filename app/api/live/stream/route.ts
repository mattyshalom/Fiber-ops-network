import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { hasModule } from "@/lib/modules";
import { liveStreamResponse } from "@/lib/live-stream";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/live/stream — one server-sent-events connection per browser tab for
 * every live feature (monitoring alarms, team chat). Each message is only a
 * wake-up ("event: live", data { k }); see lib/live-stream.ts.
 */
export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!(await hasModule(session.organizationId, "monitoring")) && !(await hasModule(session.organizationId, "chat"))) return NextResponse.json({ error: "No live features are enabled." }, { status: 404 });
  return liveStreamResponse(request, session.organizationId);
}
