import { NextResponse } from "next/server";
import { z } from "zod";
import { approveOperation, DeviceOperationError, stopOperation } from "@/lib/device-operations";
import { requireNms, UUID } from "@/lib/nms/api";

type Context = { params: Promise<{ id: string }> };
const schema = z.object({ action: z.enum(["approve", "reject", "cancel"]), note: z.string().trim().max(300).optional().nullable() }).strict();

/**
 * POST /api/nms/operations/:id { action: "approve" | "reject" | "cancel", note? }
 * Approve / reject: an administrator or NOC engineer with two-step sign-in who did not ask for it.
 * Cancel: the person who asked, or an administrator, before it runs.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Operation not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose approve, reject or cancel." }, { status: 400 });
  const actor = { id: session.id, organizationId: session.organizationId, role: session.role };
  try {
    if (parsed.data.action === "approve") await approveOperation(actor, id);
    else await stopOperation(actor, id, parsed.data.action, parsed.data.note);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DeviceOperationError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
