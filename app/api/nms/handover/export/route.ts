import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { dayCsv, DAY_RE } from "@/lib/nms/handover";

/** GET /api/nms/handover/export?day=YYYY-MM-DD — a day's shift handover notes as CSV. */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const day = new URL(request.url).searchParams.get("day") ?? "";
  if (!DAY_RE.test(day)) return NextResponse.json({ error: "Choose a day (YYYY-MM-DD)." }, { status: 400 });
  const r = await dayCsv(session.organizationId, day);
  return new NextResponse(r.csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="shift-handover-${r.day}.csv"`, "Cache-Control": "no-store" } });
}
