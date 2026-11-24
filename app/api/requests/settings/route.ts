import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { requireRequests } from "@/lib/billing/requests-api";
import { readRequestSettings, requestSettingsSchema } from "@/lib/billing/requests";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

/** GET /api/requests/settings — the sign-up page and coverage settings. */
export async function GET() {
  const { session, response } = await requireRequests(true);
  if (!session) return response;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  const groups = await prisma.nmsTelegramChat.findMany({ where: { organizationId: session.organizationId }, select: { id: true, title: true }, orderBy: { title: "asc" } });
  return NextResponse.json({ ...readRequestSettings(org.settings), groups, organizationId: session.organizationId, canEdit: isAdminRole(session.role) });
}

/** PUT /api/requests/settings — administrators. */
export async function PUT(request: Request) {
  const { session, response } = await requireRequests(true);
  if (!session) return response;
  if (!isAdminRole(session.role)) return NextResponse.json({ error: "Only administrators can change these settings." }, { status: 403 });
  const parsed = requestSettingsSchema.strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  if (parsed.data.groupIds.length && (await prisma.nmsTelegramChat.count({ where: { organizationId: session.organizationId, id: { in: parsed.data.groupIds } } })) !== parsed.data.groupIds.length) {
    return NextResponse.json({ error: "Choose groups linked to this organization." }, { status: 400 });
  }
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  await prisma.$transaction([
    prisma.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), requests: parsed.data } as Prisma.InputJsonValue } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "REQUEST_SETTINGS_SAVED", entityType: "Organization", entityId: session.organizationId,
      details: { label: parsed.data.enabled ? "Sign-up page on" : "Sign-up page off", from: readRequestSettings(org.settings), to: parsed.data } } }),
  ]);
  return NextResponse.json(parsed.data);
}
