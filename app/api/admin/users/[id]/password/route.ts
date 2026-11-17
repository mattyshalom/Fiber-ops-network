import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { MAX_PASSWORD_LENGTH, passwordPolicyError } from "@/lib/password-policy";
import { prisma } from "@/lib/prisma";

const schema = z.object({ newPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH) });

// Administrators set a temporary password for a colleague who is locked out; it signs out their other sessions.
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "User ID is invalid." }, { status: 400 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a new password." }, { status: 400 });

  const user = await prisma.user.findFirst({
    where: { id, organizationId: session.organizationId },
    select: { id: true, email: true, displayName: true, role: true },
  });
  if (!user) return NextResponse.json({ error: "User not found." }, { status: 404 });
  if (isAdminRole(user.role)) {
    return NextResponse.json({ error: "Administrator passwords can only be changed by the account owner." }, { status: 403 });
  }
  const policyError = passwordPolicyError(parsed.data.newPassword, { email: user.email });
  if (policyError) return NextResponse.json({ error: policyError }, { status: 400 });

  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, passwordChangedAt: new Date(), passwordSetByAdmin: true, sessionVersion: { increment: 1 } },
    }),
    prisma.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "PASSWORD_RESET_BY_ADMIN",
        entityType: "User",
        entityId: user.id,
        details: { label: user.displayName, searchText: `${user.displayName} password reset by administrator` },
      },
    }),
  ]);
  return NextResponse.json({ ok: true });
}
