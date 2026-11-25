import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { createSession } from "@/lib/session";

/** Fixtures and request helpers shared by the integration tests. */

export type Role = "ORG_ADMIN" | "NETWORK_PLANNER" | "NOC_ENGINEER" | "ENGINEER" | "CUSTOMER_SUPPORT" | "FIELD_SUPERVISOR" | "ACCOUNTS";
export type TestUser = { id: string; email: string; name: string; organizationId: string; role: Role };

const jar = () => (globalThis as unknown as { __cookieJar: Map<string, string> }).__cookieJar;

/** A fresh organization with one user per role. Every name is unique, so files never collide. */
export async function createOrg(label: string) {
  const tag = randomUUID().slice(0, 8);
  const org = await prisma.organization.create({ data: { name: `${label} ${tag}` } });
  const roles: Role[] = ["ORG_ADMIN", "NETWORK_PLANNER", "NOC_ENGINEER", "ENGINEER", "CUSTOMER_SUPPORT", "FIELD_SUPERVISOR", "ACCOUNTS"];
  const users = {} as Record<Role, TestUser>;
  for (const role of roles) {
    const email = `${role.toLowerCase()}-${tag}@it.invalid`;
    const user = await prisma.user.create({ data: { organizationId: org.id, email, displayName: `${role} ${tag}`, role, passwordHash: "x" } });
    users[role] = { id: user.id, email, name: user.displayName, organizationId: org.id, role };
  }
  return { id: org.id, tag, users };
}

/** Sign in through the real session code; subsequent route calls act as this user. */
export async function signInAs(user: TestUser) {
  jar().clear();
  await createSession({ id: user.id, email: user.email, name: user.name, organizationId: user.organizationId, role: user.role });
}

export function signOut() {
  jar().clear();
}

export function request(path: string, init: { method?: string; body?: unknown } = {}) {
  return new Request(`http://integration.test${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.body === undefined || init.body instanceof FormData ? undefined : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : init.body instanceof FormData ? init.body : JSON.stringify(init.body),
  });
}

export const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });

export async function readJson<T = Record<string, unknown>>(response: Response | undefined | null) {
  if (!response) throw new Error("Route returned no response.");
  return { status: response.status, body: (await response.json().catch(() => null)) as T };
}

/** A closure asset (with an optional install date) in the organization. */
export async function createClosure(organizationId: string, code: string, installedAt?: string) {
  return prisma.asset.create({
    data: {
      organizationId, code, name: code, type: "CLOSURE", status: "INSTALLED",
      geometry: { type: "Point", coordinates: [3.6, 6.7] },
      properties: { closure: { closureType: "DOME", installedAt: installedAt ?? null } },
    },
  });
}

/** Pretend middleware.ts stamped this API path on the next calls (null: no stamp, as before). */
export function setRequestPath(path: string | null) {
  (globalThis as unknown as { __requestPath: { path: string | null } }).__requestPath.path = path;
}
