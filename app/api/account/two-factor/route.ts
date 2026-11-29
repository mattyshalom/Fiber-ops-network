import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { clearLoginFailures, loginRetryAfterSeconds, loginThrottleKey, recordLoginFailure } from "@/lib/login-throttle";
import { confirmSetup, disableTwoFactor, newRecoveryCodesFor, startSetup, TwoFactorError, twoFactorStatus } from "@/lib/two-factor";

/**
 * Your own two-step sign-in (docs/p13-operations-platform-plan.md T1).
 *   GET                                                   status
 *   POST { action: "start" }                              new secret: QR code and the key to type
 *   POST { action: "confirm", code }                      turn it on; returns the recovery codes once
 *   POST { action: "disable", password, code }            turn it off (not when your organization requires it)
 *   POST { action: "recovery-codes", password, code }     replace the recovery codes
 */
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("confirm"), code: z.string().trim().min(6).max(10) }),
  z.object({ action: z.literal("disable"), password: z.string().min(1).max(200), code: z.string().trim().min(6).max(20) }),
  z.object({ action: z.literal("recovery-codes"), password: z.string().min(1).max(200), code: z.string().trim().min(6).max(20) }),
]);

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  return NextResponse.json(await twoFactorStatus(session.id));
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter the code from your authenticator app." }, { status: 400 });
  const input = parsed.data;
  // Wrong codes and passwords here count like wrong sign-ins.
  const throttleKey = loginThrottleKey(`two-factor:${session.id}`, "account");
  if (input.action !== "start" && loginRetryAfterSeconds(throttleKey) > 0) return NextResponse.json({ error: "Too many wrong attempts. Try again later." }, { status: 429 });
  try {
    if (input.action === "start") return NextResponse.json(await startSetup(session.id));
    if (input.action === "confirm") {
      const recoveryCodes = await confirmSetup(session.id, input.code);
      clearLoginFailures(throttleKey);
      return NextResponse.json({ recoveryCodes });
    }
    if (input.action === "disable") {
      await disableTwoFactor(session.id, input.password, input.code);
      clearLoginFailures(throttleKey);
      return NextResponse.json({ ok: true });
    }
    const recoveryCodes = await newRecoveryCodesFor(session.id, input.password, input.code);
    clearLoginFailures(throttleKey);
    return NextResponse.json({ recoveryCodes });
  } catch (error) {
    if (error instanceof TwoFactorError) {
      if (error.status === 403 || error.status === 400) recordLoginFailure(throttleKey);
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
