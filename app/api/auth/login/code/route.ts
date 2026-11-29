import { NextResponse } from "next/server";
import { z } from "zod";
import { clearLoginFailures, loginRetryAfterSeconds, loginThrottleKey, recordLoginFailure } from "@/lib/login-throttle";
import { prisma } from "@/lib/prisma";
import { createSession } from "@/lib/session";
import { checkSecondStep, endChallenge, readChallenge, recordLogin } from "@/lib/two-factor";

const schema = z.object({ code: z.string().trim().min(6).max(20) });

/**
 * POST /api/auth/login/code { code } — the second step: the 6-digit code from the authenticator
 * app, or a one-time recovery code. Needs the "code needed" cookie from POST /api/auth/login
 * (5 minutes). Five wrong codes lock the account's code step for 15 minutes.
 */
export async function POST(request: Request) {
  const challenge = await readChallenge();
  if (!challenge) return NextResponse.json({ error: "The sign-in step expired. Enter your password again.", restart: true }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter the 6-digit code from your authenticator app." }, { status: 400 });

  const throttleKey = loginThrottleKey(`code:${challenge.userId}`, "two-factor");
  const retryAfter = loginRetryAfterSeconds(throttleKey);
  if (retryAfter > 0) return NextResponse.json({ error: "Too many wrong codes. Try again later." }, { status: 429, headers: { "Retry-After": String(retryAfter) } });

  const user = await prisma.user.findFirst({
    where: { id: challenge.userId, organizationId: challenge.organizationId, isActive: true },
    select: { id: true, email: true, displayName: true, organizationId: true, role: true, sessionVersion: true, totpEnabledAt: true, organization: { select: { suspendedAt: true } } },
  });
  // Password changed, account reset or deactivated meanwhile: start again.
  if (!user || user.sessionVersion !== challenge.sessionVersion || !user.totpEnabledAt || user.organization.suspendedAt) {
    await endChallenge();
    return NextResponse.json({ error: "The sign-in step expired. Enter your password again.", restart: true }, { status: 401 });
  }

  const method = await checkSecondStep(user.id, parsed.data.code);
  if (!method) {
    recordLoginFailure(throttleKey);
    await recordLogin(request, user, "WRONG_CODE");
    return NextResponse.json({ error: "That code is not right. Use the newest code in the app." }, { status: 401 });
  }
  clearLoginFailures(throttleKey);
  await endChallenge();
  await createSession({ id: user.id, email: user.email, name: user.displayName, organizationId: user.organizationId, role: user.role });
  await recordLogin(request, user, "SUCCESS", method);
  const left = method === "RECOVERY_CODE" ? (await prisma.user.findUnique({ where: { id: user.id }, select: { totpRecoveryCodes: true } }))?.totpRecoveryCodes.length ?? 0 : null;
  return NextResponse.json({ user: { name: user.displayName, email: user.email, role: user.role }, recoveryCodesLeft: left });
}
