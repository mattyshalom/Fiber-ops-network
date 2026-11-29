import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createSession } from "@/lib/session";
import { clearLoginFailures, loginRetryAfterSeconds, loginThrottleKey, recordLoginFailure } from "@/lib/login-throttle";
import { clientIp, endChallenge, recordLogin, startChallenge } from "@/lib/two-factor";

const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
});

/**
 * POST /api/auth/login { email, password }
 *   → { user } with a session, or { twoFactor: true } when the account uses two-step sign-in:
 *     the code then goes to POST /api/auth/login/code within 5 minutes.
 * Every attempt on a known account is kept in the sign-in history (docs/p13 T1).
 */
export async function POST(request: Request) {
  const parsed = loginSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email and password." }, { status: 400 });

  const email = parsed.data.email.trim().toLowerCase();
  const ip = clientIp(request) || "local";
  const throttleKey = loginThrottleKey(email, ip);
  const user = await prisma.user.findFirst({ where: { email }, select: { id: true, email: true, displayName: true, passwordHash: true, organizationId: true, role: true, isActive: true, sessionVersion: true, totpEnabledAt: true, organization: { select: { suspendedAt: true } } } });
  const retryAfter = loginRetryAfterSeconds(throttleKey);
  if (retryAfter > 0) {
    if (user) await recordLogin(request, user, "LOCKED_OUT");
    return NextResponse.json(
      { error: "Too many failed sign-in attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }
  if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash)) || !user.isActive) {
    recordLoginFailure(throttleKey);
    if (user) await recordLogin(request, user, user.isActive ? "WRONG_PASSWORD" : "INACTIVE");
    return NextResponse.json({ error: "Email or password is incorrect." }, { status: 401 });
  }
  clearLoginFailures(throttleKey);
  // Only after the password matched, so a suspension does not reveal which e-mails exist.
  if (user.organization.suspendedAt) {
    await recordLogin(request, user, "ORG_SUSPENDED");
    return NextResponse.json({ error: "Your organization's access is paused. Contact your FiberOps provider." }, { status: 403 });
  }

  if (user.totpEnabledAt) {
    await startChallenge(user);
    await recordLogin(request, user, "CODE_NEEDED");
    return NextResponse.json({ twoFactor: true });
  }

  await endChallenge();
  await createSession({
    id: user.id,
    email: user.email,
    name: user.displayName,
    organizationId: user.organizationId,
    role: user.role,
  });
  await recordLogin(request, user, "SUCCESS", "PASSWORD");
  return NextResponse.json({ user: { name: user.displayName, email: user.email, role: user.role } });
}
