import { NextResponse } from "next/server";
import { z } from "zod";
import { closeDay, DAY_RE } from "@/lib/billing/accounts";
import { requireBilling } from "@/lib/billing/api";

const schema = z.object({ day: z.string().regex(DAY_RE, "Choose a day."), note: z.string().trim().max(300).optional() }).strict();

/** POST /api/billing/accounts/close { day, note? } — confirm a day's takings (Accounts, administrators). */
export async function POST(request: Request) {
  const { session, response } = await requireBilling("finance");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Choose a day." }, { status: 400 });
  try {
    return NextResponse.json(await closeDay(session.organizationId, session.id, parsed.data.day, parsed.data.note || null));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to close the day." }, { status: 400 });
  }
}
