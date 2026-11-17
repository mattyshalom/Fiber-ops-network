import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { clearLoginFailures, loginRetryAfterSeconds, loginThrottleKey, recordLoginFailure } from "@/lib/login-throttle";
import { MAX_PASSWORD_LENGTH, passwordPolicyError } from "@/lib/password-policy";
import { prisma } from "@/lib/prisma";
import { createSession } from "@/lib/session";

const schema = z.object({
  currentPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  newPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter your current and new password." }, { status: 400 });
  const { currentPassword, newPassword } = parsed.data;

  const throttleKey = loginThrottleKey(`password:${session.id}`, "account");
  if (loginRetryAfterSeconds(throttleKey) > 0) {
    return NextResponse.json({ error: "Too many incorrect attempts. Try again later." }, { status: 429 });
  }
  const user = await prisma.user.findFirst({
    where: { id: session.id, organizationId: session.organizationId },
    select: { id: true, email: true, displayName: true, passwordHash: true, organizationId: true, role: true },
  });
  if (!user) return NextResponse.json({ error: "Account not found." }, { status: 404 });
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    recordLoginFailure(throttleKey);
    return NextResponse.json({ error: "Your current password is incorrect." }, { status: 403 });
  }
  clearLoginFailures(throttleKey);
  const policyError = passwordPolicyError(newPassword, { email: user.email, currentPassword });
  if (policyError) return NextResponse.json({ error: policyError }, { status: 400 });

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, passwordChangedAt: new Date(), passwordSetByAdmin: false, sessionVersion: { increment: 1 } },
    }),
    prisma.auditEvent.create({
      data: {
        organizationId: user.organizationId,
        actorId: user.id,
        action: "PASSWORD_CHANGED",
        entityType: "User",
        entityId: user.id,
        details: { label: user.displayName, searchText: `${user.displayName} password changed` },
      },
    }),
  ]);
  // Incrementing the session version signs out other devices; issue a fresh session for this one.
  await createSession({ id: user.id, email: user.email, name: user.displayName, organizationId: user.organizationId, role: user.role });
  return NextResponse.json({ ok: true });
}

// The user chooses to keep the password an administrator gave them.
export async function DELETE() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  await prisma.user.updateMany({
    where: { id: session.id, organizationId: session.organizationId },
    data: { passwordSetByAdmin: false },
  });
  return NextResponse.json({ ok: true });
}
