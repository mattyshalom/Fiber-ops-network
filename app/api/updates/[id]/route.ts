import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { cancelUpdate, canManageUpdates, UpdateError } from "@/lib/updates";

/** Cancel an update that has not started yet. */
export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!(await canManageUpdates(session))) return NextResponse.json({ error: "Only the administrators of the organization that runs this server can update it." }, { status: 403 });
  const { id } = await context.params;
  if (!/^\d{1,18}$/.test(id)) return NextResponse.json({ error: "Update not found." }, { status: 404 });
  try {
    await cancelUpdate(session, BigInt(id));
    return NextResponse.json({ cancelled: true });
  } catch (error) {
    if (error instanceof UpdateError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
