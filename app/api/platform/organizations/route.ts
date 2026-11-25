import { NextResponse } from "next/server";
import { createOrganization, createOrgSchema, listOrganizations, platformHistory, PlatformError, requirePlatform } from "@/lib/platform";
import { MODULE_LABELS, MODULES, serverHasModule } from "@/lib/modules";

/** GET /api/platform/organizations — every organization with modules and counts, plus recent changes (platform operator). */
export async function GET() {
  const { session, response } = await requirePlatform();
  if (!session) return response;
  const [organizations, history] = await Promise.all([listOrganizations(), platformHistory()]);
  return NextResponse.json({
    me: session.organizationId,
    modules: MODULES.map((key) => ({ key, label: MODULE_LABELS[key], serverOn: serverHasModule(key) })),
    organizations,
    history: history.map((h) => ({ id: h.id, action: h.action, at: h.createdAt, organization: h.organization.name, by: h.actor?.displayName ?? null, label: (h.details as { label?: string }).label ?? h.action })),
  });
}

/** POST /api/platform/organizations { name, adminName, adminEmail, modules } — the one-time password is returned once. */
export async function POST(request: Request) {
  const { session, response } = await requirePlatform();
  if (!session) return response;
  const parsed = createOrgSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the form." }, { status: 400 });
  try {
    return NextResponse.json(await createOrganization(session, parsed.data), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PlatformError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
