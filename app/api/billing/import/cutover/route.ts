import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling, USERNAME } from "@/lib/billing/api";
import { cutoverCommands, cutoverStatus } from "@/lib/billing/import";

/** GET /api/billing/import/cutover — imported subscribers and whether each already logs in through RADIUS. */
export async function GET() {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const rows = await cutoverStatus(session.organizationId);
  return NextResponse.json({ rows, onRadius: rows.filter((r) => r.onRadius).length });
}

const schema = z.object({ usernames: z.array(z.string().regex(USERNAME)).min(1).max(2000), mode: z.enum(["NEXT_RECONNECT", "NOW"]).default("NEXT_RECONNECT") });

/** POST /api/billing/import/cutover — the MikroTik commands to move chosen subscribers to RADIUS (and to undo). Changes nothing itself. */
export async function POST(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose the subscribers." }, { status: 400 });
  return NextResponse.json(cutoverCommands(parsed.data.usernames, parsed.data.mode));
}
