import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { deleteNote, HandoverError, updateNote } from "@/lib/nms/handover";
import { canManageNms } from "@/lib/roles";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ resolved: z.boolean().optional(), important: z.boolean().optional() }).strict()
  .refine((v) => v.resolved !== undefined || v.important !== undefined, "Nothing to change.");

const fail = (error: unknown) => (error instanceof HandoverError ? NextResponse.json({ error: error.message }, { status: error.status }) : Promise.reject(error));

/** PATCH /api/nms/handover/:id { resolved?, important? } — mark done / reopen, flag important (NOC, administrators). */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Note not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Nothing to change." }, { status: 400 });
  try { return NextResponse.json(await updateNote(session.organizationId, session.id, id, parsed.data)); } catch (e) { return fail(e); }
}

/** DELETE /api/nms/handover/:id — only a note written by mistake: its author within an hour, or an administrator. */
export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Note not found." }, { status: 404 });
  try { await deleteNote(session.organizationId, { id: session.id, isAdmin: canManageNms(session.role) }, id); return NextResponse.json({ ok: true }); } catch (e) { return fail(e); }
}
