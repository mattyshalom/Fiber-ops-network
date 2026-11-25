import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { nocWall } from "@/lib/nms/wall";

/** GET /api/nms/wall — the NOC wall's whole picture (docs/p11-modules.md §8). */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  return NextResponse.json(await nocWall(session.organizationId), { headers: { "Cache-Control": "no-store" } });
}
