import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { interfaceSummary } from "@/lib/nms/interface-summary";

type Context = { params: Promise<{ id: string }> };
const HOURS = new Set([1, 6, 24, 48, 168, 720, 8760]);

/**
 * GET /api/nms/interfaces/:id/summary?hours=24 — the interface page: availability
 * (24 h, 7 and 30 days), traffic figures over `hours`, recent alarm history.
 */
export async function GET(request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  const url = new URL(request.url);
  const minutes = Number(url.searchParams.get("minutes"));
  const asked = Number(url.searchParams.get("hours") ?? 24);
  // 5 and 15 minutes (docs/p12-noc.md N1), else the usual hour ranges.
  const hours = minutes === 5 || minutes === 15 ? minutes / 60 : HOURS.has(asked) ? asked : 24;
  const summary = await interfaceSummary(session.organizationId, id, hours);
  if (!summary) return NextResponse.json({ error: "Interface not found." }, { status: 404 });
  return NextResponse.json(summary);
}
