import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createSession } from "@/lib/session";
import { clearLoginFailures, loginRetryAfterSeconds, loginThrottleKey, recordLoginFailure } from "@/lib/login-throttle";

const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
});

export async function POST(request: Request) {
  const parsed = loginSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email and password." }, { status: 400 });

  const email = parsed.data.email.trim().toLowerCase();
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const throttleKey = loginThrottleKey(email, ip);
  const retryAfter = loginRetryAfterSeconds(throttleKey);
  if (retryAfter > 0) {
    return NextResponse.json(
      { error: "Too many failed sign-in attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(retryAfter) } },
    );
  }
  const user = await prisma.user.findFirst({ where: { email }, select: { id: true, email: true, displayName: true, passwordHash: true, organizationId: true, role: true, isActive: true, organization: { select: { suspendedAt: true } } } });
  if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash)) || !user.isActive) {
    recordLoginFailure(throttleKey);
    return NextResponse.json({ error: "Email or password is incorrect." }, { status: 401 });
  }
  clearLoginFailures(throttleKey);
  // Only after the password matched, so a suspension does not reveal which e-mails exist.
  if (user.organization.suspendedAt) return NextResponse.json({ error: "Your organization's access is paused. Contact your FiberOps provider." }, { status: 403 });

  await createSession({
    id: user.id,
    email: user.email,
    name: user.displayName,
    organizationId: user.organizationId,
    role: user.role,
  });
  return NextResponse.json({ user: { name: user.displayName, email: user.email, role: user.role } });
}
