import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { last24h } from "@/lib/nms/ping-report";
import { createTarget, listTargets, PingWatchError, targetSchema } from "@/lib/nms/ping-watch";

/** GET /api/nms/ping-targets — the ping-watch addresses (docs/p12-noc.md §12). */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const targets = await listTargets(session.organizationId);
  const day = await last24h(session.organizationId, targets);
  return NextResponse.json(targets.map((t) => ({ ...t, availability24h: day.get(t.id)?.availabilityPct ?? null, outages24h: day.get(t.id)?.outages ?? 0, flapping: day.get(t.id)?.flapping ?? false })), { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/nms/ping-targets { name, address, icon, group?, customerId? } — NOC engineers and administrators. */
export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = targetSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    return NextResponse.json(await createTarget(session.organizationId, session.id, parsed.data), { status: 201 });
  } catch (e) {
    if (e instanceof PingWatchError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
