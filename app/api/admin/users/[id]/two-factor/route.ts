import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { resetTwoFactorByAdmin, TwoFactorError } from "@/lib/two-factor";

/** DELETE /api/admin/users/:id/two-factor — clear a colleague's two-step sign-in (lost phone). Signs them out. */
export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "User ID is invalid." }, { status: 400 });
  try {
    await resetTwoFactorByAdmin({ id: session.id, organizationId: session.organizationId }, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof TwoFactorError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
