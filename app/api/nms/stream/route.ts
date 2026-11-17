import { liveStreamResponse } from "@/lib/live-stream";
import { requireNms } from "@/lib/nms/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/nms/stream — kept for compatibility; the app now uses /api/live/stream.
 * Server-sent events ("event: nms") for the caller's organization.
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  return liveStreamResponse(request, session.organizationId, "nms");
}
