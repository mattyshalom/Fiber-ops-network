import { NextResponse } from "next/server";
import { z } from "zod";
import { PlatformError, requirePlatform, updateOrganization, updateOrgSchema } from "@/lib/platform";

/** PATCH /api/platform/organizations/:id { name?, modules?, suspended?, reason? } (platform operator). */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { session, response } = await requirePlatform();
  if (!session) return response;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Organization not found." }, { status: 404 });
  const parsed = updateOrgSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    return NextResponse.json(await updateOrganization(session, id, parsed.data));
  } catch (error) {
    if (error instanceof PlatformError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
