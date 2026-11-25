import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { deviceAvailability } from "@/lib/nms/device-availability";

/** GET /api/nms/devices/:id/availability — 24 h, 7 and 30 days, and recent outages (docs/p12-noc.md N4). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const r = await deviceAvailability(session.organizationId, id);
  if (!r) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
}
