import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms } from "@/lib/nms/api";
import { activeNotes, createNote, dayNotes } from "@/lib/nms/handover";

const schema = z.object({ body: z.string().trim().min(3, "Write the note.").max(2000), important: z.boolean().optional() }).strict();

/**
 * GET /api/nms/handover — open notes (important first) and how many were done today.
 * GET /api/nms/handover?day=YYYY-MM-DD — that day's notes with what became of them (docs/p12-noc.md §11).
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const day = new URL(request.url).searchParams.get("day");
  return NextResponse.json(day ? await dayNotes(session.organizationId, day) : await activeNotes(session.organizationId), { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/nms/handover { body, important? } — NOC engineers and administrators leave a note for the next shift. */
export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Write the note." }, { status: 400 });
  const note = await createNote(session.organizationId, session.id, parsed.data.body, parsed.data.important ?? false);
  return NextResponse.json({ id: note.id }, { status: 201 });
}
