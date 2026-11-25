import { NextResponse } from "next/server";
import { requireNms, UUID } from "@/lib/nms/api";
import { deleteTarget, PingWatchError, targetUpdateSchema, updateTarget } from "@/lib/nms/ping-watch";

type Context = { params: Promise<{ id: string }> };
const fail = (e: unknown) => (e instanceof PingWatchError ? NextResponse.json({ error: e.message }, { status: e.status }) : Promise.reject(e));

/** PATCH /api/nms/ping-targets/:id — rename, change address / icon / group / customer, pause or resume. */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Address not found." }, { status: 404 });
  const parsed = targetUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try { await updateTarget(session.organizationId, session.id, id, parsed.data); return NextResponse.json({ ok: true }); } catch (e) { return fail(e); }
}

/** DELETE /api/nms/ping-targets/:id — stop watching an address (its history goes with it). */
export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Address not found." }, { status: 404 });
  try { await deleteTarget(session.organizationId, session.id, id); return NextResponse.json({ ok: true }); } catch (e) { return fail(e); }
}
