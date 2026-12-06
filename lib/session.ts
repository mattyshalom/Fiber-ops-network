import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";

const COOKIE_NAME = "fiberops_session";

function secretKey() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }
  return new TextEncoder().encode(secret);
}

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  organizationId: string;
  role: string;
};

export async function createSession(user: SessionUser) {
  const currentUser = await prisma.user.findFirst({
    where: { id: user.id, organizationId: user.organizationId, isActive: true },
    select: { sessionVersion: true },
  });
  if (!currentUser) throw new Error("Cannot create a session for an inactive or missing account.");
  const token = await new SignJWT({ ...user, sessionVersion: currentUser.sessionVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(secretKey());
  const store = await cookies();
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 8 * 60 * 60,
  });
}

export async function getSession(): Promise<(SessionUser & { passwordSetByAdmin: boolean; fieldMapper: boolean }) | null> {
  const store = await cookies();
  const token = store.get(COOKIE_NAME)?.value;
  if (!token) return null;

  let tokenUser: SessionUser;
  let issuedAt = 0;
  let tokenSessionVersion = 0;
  try {
    const { payload } = await jwtVerify(token, secretKey());
    if (
      typeof payload.id !== "string" ||
      typeof payload.email !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.organizationId !== "string" ||
      typeof payload.role !== "string" ||
      typeof payload.iat !== "number" ||
      typeof payload.sessionVersion !== "number"
    ) return null;

    issuedAt = payload.iat;
    tokenSessionVersion = payload.sessionVersion;
    tokenUser = {
      id: payload.id,
      email: payload.email,
      name: payload.name,
      organizationId: payload.organizationId,
      role: payload.role,
    };
  } catch {
    return null;
  }

  const user = await prisma.user.findFirst({
    where: { id: tokenUser.id, organizationId: tokenUser.organizationId },
    select: { email: true, displayName: true, role: true, passwordChangedAt: true, passwordSetByAdmin: true, fieldMapper: true, isActive: true, sessionVersion: true, organization: { select: { suspendedAt: true } } },
  });
  if (!user?.isActive) return null;
  if (user.organization.suspendedAt) return null; // suspended by the platform operator (docs/p11-modules.md §7)
  if (user.sessionVersion !== tokenSessionVersion) return null;
  // Sessions issued before the latest password change or reset are no longer valid.
  if (user.passwordChangedAt && issuedAt < Math.floor(user.passwordChangedAt.getTime() / 1000)) return null;
  return { ...tokenUser, email: user.email, name: user.displayName, role: user.role, passwordSetByAdmin: user.passwordSetByAdmin, fieldMapper: user.fieldMapper };
}

export async function clearSession() {
  const store = await cookies();
  store.delete(COOKIE_NAME);
}
