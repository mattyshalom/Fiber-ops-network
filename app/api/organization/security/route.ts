import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { readSecuritySettings, securitySettingsSchema, twoFactorStatus } from "@/lib/two-factor";

/**
 * Organization security settings (docs/p13 T1), administrators only.
 *   GET                              { requireTwoFactor, staff: [{ id, name, role, twoFactor }] }
 *   PUT { requireTwoFactor }         require two-step sign-in for administrators and NOC engineers
 * Turning the requirement on needs your own two-step sign-in on first.
 */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const [org, staff] = await Promise.all([
    prisma.organization.findUnique({ where: { id: session.organizationId }, select: { settings: true } }),
    prisma.user.findMany({ where: { organizationId: session.organizationId, isActive: true }, select: { id: true, displayName: true, role: true, totpEnabledAt: true }, orderBy: { displayName: "asc" } }),
  ]);
  return NextResponse.json({
    ...readSecuritySettings(org?.settings),
    staff: staff.map((u) => ({ id: u.id, name: u.displayName, role: u.role, twoFactor: !!u.totpEnabledAt })),
  });
}

export async function PUT(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const parsed = securitySettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid security settings." }, { status: 400 });
  if (parsed.data.requireTwoFactor && !(await twoFactorStatus(session.id)).enabled) {
    return NextResponse.json({ error: "Turn on two-step sign-in for your own account first (the shield button in the top bar)." }, { status: 409 });
  }
  await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    const before = readSecuritySettings(org.settings);
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), security: parsed.data } as Prisma.InputJsonValue } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "SECURITY_SETTINGS_UPDATED", entityType: "Organization", entityId: session.organizationId, details: { label: `Two-step sign-in ${parsed.data.requireTwoFactor ? "required" : "optional"} for administrators and NOC`, changes: { requireTwoFactor: { from: before.requireTwoFactor, to: parsed.data.requireTwoFactor } } } } });
  });
  return NextResponse.json(parsed.data);
}
