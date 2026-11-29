import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import QRCode from "qrcode";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hashRecoveryCode, isRecoveryCode, newRecoveryCodes, newSecret, otpauthUri, verifyCode } from "@/lib/totp";
import { decryptSecret, encryptSecret } from "@/lib/webhooks/crypto";

/**
 * Two-step sign-in and the sign-in history (docs/p13-operations-platform-plan.md T1).
 *
 * The authenticator secret is encrypted with the same key as device credentials. After the
 * password matches, an account with two-step sign-in gets a short-lived, signed "code needed"
 * cookie instead of a session; the session is only issued once the 6-digit code (or a one-time
 * recovery code) is right. An organization can require it for administrators and NOC engineers.
 */

export class TwoFactorError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/** Roles an organization can require two-step sign-in for: those that will approve and run device changes. */
export const TWO_FACTOR_ROLES = new Set(["PLATFORM_ADMIN", "ORG_ADMIN", "NOC_ENGINEER"]);

export const securitySettingsSchema = z.object({ requireTwoFactor: z.boolean().default(false) });
export type SecuritySettings = z.infer<typeof securitySettingsSchema>;
export function readSecuritySettings(settings: unknown): SecuritySettings {
  const parsed = securitySettingsSchema.safeParse((settings as { security?: unknown } | null)?.security ?? {});
  return parsed.success ? parsed.data : { requireTwoFactor: false };
}
export const twoFactorRequiredFor = (role: string, settings: unknown) => TWO_FACTOR_ROLES.has(role) && readSecuritySettings(settings).requireTwoFactor;

// ---- Sign-in history ------------------------------------------------------------------------

export type LoginOutcome = "SUCCESS" | "WRONG_PASSWORD" | "LOCKED_OUT" | "INACTIVE" | "ORG_SUSPENDED" | "CODE_NEEDED" | "WRONG_CODE";
const KEEP_DAYS = 180;

/** The caller's address: Cloudflare's header first (the tunnel), then the proxy chain. */
export function clientIp(request: Request) {
  return request.headers.get("cf-connecting-ip")?.trim()
    || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || null;
}

export async function recordLogin(request: Request, user: { id: string; organizationId: string }, outcome: LoginOutcome, method?: "PASSWORD" | "AUTHENTICATOR" | "RECOVERY_CODE") {
  await prisma.loginEvent.create({
    data: { organizationId: user.organizationId, userId: user.id, outcome, method: method ?? null, ip: clientIp(request)?.slice(0, 64) ?? null, userAgent: request.headers.get("user-agent")?.slice(0, 200) ?? null },
  }).catch(() => undefined); // the history must never stop a sign-in
  // Old rows go now and then, without a separate job.
  if (Math.random() < 0.02) await prisma.loginEvent.deleteMany({ where: { at: { lt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } } }).catch(() => undefined);
}

// ---- "Code needed" step between password and session -------------------------------------------

const CHALLENGE_COOKIE = "fiberops_2fa";
const CHALLENGE_AUDIENCE = "fiberops-two-factor";
const CHALLENGE_SECONDS = 5 * 60;
const key = () => {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters.");
  return new TextEncoder().encode(secret);
};

export async function startChallenge(user: { id: string; organizationId: string; sessionVersion: number }) {
  const token = await new SignJWT({ org: user.organizationId, sv: user.sessionVersion })
    .setProtectedHeader({ alg: "HS256" }).setSubject(user.id).setAudience(CHALLENGE_AUDIENCE)
    .setIssuedAt().setExpirationTime(`${CHALLENGE_SECONDS}s`).sign(key());
  (await cookies()).set(CHALLENGE_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/api/auth", maxAge: CHALLENGE_SECONDS });
}

/** The account waiting for its code, or null when the step expired or was never started. */
export async function readChallenge(): Promise<{ userId: string; organizationId: string; sessionVersion: number } | null> {
  const token = (await cookies()).get(CHALLENGE_COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key(), { audience: CHALLENGE_AUDIENCE });
    if (typeof payload.sub !== "string" || typeof payload.org !== "string" || typeof payload.sv !== "number") return null;
    return { userId: payload.sub, organizationId: payload.org, sessionVersion: payload.sv };
  } catch { return null; }
}

export async function endChallenge() {
  (await cookies()).set(CHALLENGE_COOKIE, "", { httpOnly: true, path: "/api/auth", maxAge: 0 });
}

// ---- Checking a code ------------------------------------------------------------------------

/**
 * Check a 6-digit code or a recovery code for an account with two-step sign-in on. A code is
 * accepted once (its step is remembered); a recovery code is removed when used.
 */
export async function checkSecondStep(userId: string, input: string, now = Date.now()): Promise<"AUTHENTICATOR" | "RECOVERY_CODE" | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { totpSecret: true, totpLastStep: true, totpRecoveryCodes: true } });
  if (!user?.totpSecret) return null;
  const text = input.trim();
  if (isRecoveryCode(text) && !/^\d{6}$/.test(text)) {
    const hash = hashRecoveryCode(text);
    if (!user.totpRecoveryCodes.includes(hash)) return null;
    // Only if it is still there: two simultaneous uses cannot both succeed.
    const r = await prisma.user.updateMany({ where: { id: userId, totpRecoveryCodes: { has: hash } }, data: { totpRecoveryCodes: user.totpRecoveryCodes.filter((h) => h !== hash) } });
    return r.count ? "RECOVERY_CODE" : null;
  }
  const step = verifyCode(decryptSecret(user.totpSecret), text, now, user.totpLastStep);
  if (step === null) return null;
  const r = await prisma.user.updateMany({ where: { id: userId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step } });
  return r.count ? "AUTHENTICATOR" : null;
}

// ---- Setting it up and turning it off -------------------------------------------------------

export async function twoFactorStatus(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { totpEnabledAt: true, totpRecoveryCodes: true, role: true, organization: { select: { settings: true } } } });
  return {
    enabled: !!user.totpEnabledAt,
    enabledAt: user.totpEnabledAt,
    recoveryCodesLeft: user.totpEnabledAt ? user.totpRecoveryCodes.length : 0,
    required: twoFactorRequiredFor(user.role, user.organization.settings),
  };
}

/** Step 1: a new secret, kept as pending until a code from the app proves it was saved. */
export async function startSetup(userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, totpEnabledAt: true, organization: { select: { name: true } } } });
  if (user.totpEnabledAt) throw new TwoFactorError("Two-step sign-in is already on. Turn it off first to move it to a new phone.", 409);
  const secret = newSecret();
  await prisma.user.update({ where: { id: userId }, data: { totpPendingSecret: encryptSecret(secret) } });
  const issuer = `FiberOps${user.organization.name ? ` (${user.organization.name.slice(0, 40)})` : ""}`;
  const uri = otpauthUri(issuer, user.email, secret);
  return { secret: secret.replace(/(.{4})/g, "$1 ").trim(), uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
}

/** Step 2: the first code from the app turns it on; the recovery codes are returned once. */
export async function confirmSetup(userId: string, code: string, now = Date.now()) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { organizationId: true, displayName: true, totpPendingSecret: true, totpEnabledAt: true } });
  if (user.totpEnabledAt) throw new TwoFactorError("Two-step sign-in is already on.", 409);
  if (!user.totpPendingSecret) throw new TwoFactorError("Start the set-up again: no code is waiting.", 409);
  const step = verifyCode(decryptSecret(user.totpPendingSecret), code, now);
  if (step === null) throw new TwoFactorError("That code is not right. Check the phone's time is set automatically and try the newest code.");
  const codes = newRecoveryCodes();
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { totpSecret: user.totpPendingSecret, totpPendingSecret: null, totpEnabledAt: new Date(now), totpLastStep: step, totpRecoveryCodes: codes.map(hashRecoveryCode) } }),
    prisma.auditEvent.create({ data: { organizationId: user.organizationId, actorId: userId, action: "TWO_FACTOR_ENABLED", entityType: "User", entityId: userId, details: { label: user.displayName, searchText: `${user.displayName} two-step sign-in turned on` } } }),
  ]);
  return codes;
}

async function checkPasswordAndCode(userId: string, password: string, code: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
  if (!(await bcrypt.compare(password, user.passwordHash))) throw new TwoFactorError("Your password is incorrect.", 403);
  if (!(await checkSecondStep(userId, code))) throw new TwoFactorError("That code is not right.", 403);
}

export async function disableTwoFactor(userId: string, password: string, code: string) {
  const status = await twoFactorStatus(userId);
  if (!status.enabled) throw new TwoFactorError("Two-step sign-in is not on.", 409);
  if (status.required) throw new TwoFactorError("Your organization requires two-step sign-in for your role, so it cannot be turned off. To move it to a new phone, ask an administrator to reset it.", 403);
  await checkPasswordAndCode(userId, password, code);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { organizationId: true, displayName: true } });
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null, totpRecoveryCodes: [] } }),
    prisma.auditEvent.create({ data: { organizationId: user.organizationId, actorId: userId, action: "TWO_FACTOR_DISABLED", entityType: "User", entityId: userId, details: { label: user.displayName, searchText: `${user.displayName} two-step sign-in turned off` } } }),
  ]);
}

export async function newRecoveryCodesFor(userId: string, password: string, code: string) {
  const status = await twoFactorStatus(userId);
  if (!status.enabled) throw new TwoFactorError("Two-step sign-in is not on.", 409);
  await checkPasswordAndCode(userId, password, code);
  const codes = newRecoveryCodes();
  const user = await prisma.user.update({ where: { id: userId }, data: { totpRecoveryCodes: codes.map(hashRecoveryCode) }, select: { organizationId: true, displayName: true } });
  await prisma.auditEvent.create({ data: { organizationId: user.organizationId, actorId: userId, action: "TWO_FACTOR_RECOVERY_CODES_RENEWED", entityType: "User", entityId: userId, details: { label: user.displayName, searchText: `${user.displayName} new recovery codes` } } });
  return codes;
}

/**
 * An administrator clears a colleague's two-step sign-in (lost phone, no recovery codes). Their
 * sessions end; if the organization requires it, they set it up again at the next sign-in.
 * Administrators' own are reset on the server (`npm run reset-two-factor -- <e-mail>`).
 */
export async function resetTwoFactorByAdmin(actor: { id: string; organizationId: string }, targetId: string) {
  const target = await prisma.user.findFirst({ where: { id: targetId, organizationId: actor.organizationId }, select: { id: true, role: true, displayName: true, totpEnabledAt: true } });
  if (!target) throw new TwoFactorError("User not found.", 404);
  if (target.id === actor.id) throw new TwoFactorError("Use your own security settings, or your recovery codes, for your account.", 403);
  if (target.role === "ORG_ADMIN" || target.role === "PLATFORM_ADMIN") throw new TwoFactorError("An administrator's two-step sign-in can only be reset on the server.", 403);
  if (!target.totpEnabledAt) throw new TwoFactorError("Two-step sign-in is not on for this account.", 409);
  await prisma.$transaction([
    prisma.user.update({ where: { id: target.id }, data: { totpSecret: null, totpPendingSecret: null, totpEnabledAt: null, totpLastStep: null, totpRecoveryCodes: [], sessionVersion: { increment: 1 } } }),
    prisma.auditEvent.create({ data: { organizationId: actor.organizationId, actorId: actor.id, action: "TWO_FACTOR_RESET_BY_ADMIN", entityType: "User", entityId: target.id, details: { label: target.displayName, searchText: `${target.displayName} two-step sign-in reset by administrator` } } }),
  ]);
}

