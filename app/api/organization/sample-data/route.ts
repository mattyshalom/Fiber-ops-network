import { NextResponse } from "next/server";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { removeSampleData, SampleDataInUse } from "@/lib/sample-data";

/** DELETE /api/organization/sample-data — an administrator removes the sample data their organization started with. */
export async function DELETE() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  try {
    const result = await removeSampleData(session.organizationId, session.id);
    if (!result.removed) return NextResponse.json({ error: "There is no sample data to remove." }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof SampleDataInUse) return NextResponse.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
