import { afterAll, vi } from "vitest";

if (!/_test(\?|$)/.test(new URL(process.env.DATABASE_URL ?? "postgresql://x/none").pathname + "?")) {
  throw new Error("Integration tests must run against a *_test database (see vitest.integration.config.ts).");
}

/**
 * Route handlers read the session from next/headers cookies(). Outside a Next
 * request there is no cookie store, so give them one: a single in-memory jar
 * that `signInAs` (helpers.ts) fills through the real createSession().
 */
const jar = new Map<string, string>();
(globalThis as unknown as { __cookieJar: Map<string, string> }).__cookieJar = jar;

// The API path middleware.ts stamps (x-fo-path); null = not stamped. Set with setRequestPath() (helpers.ts).
const stamped: { path: string | null } = { path: null };
(globalThis as unknown as { __requestPath: { path: string | null } }).__requestPath = stamped;

vi.mock("next/headers", () => ({
  headers: async () => new Headers(stamped.path ? { "x-fo-path": stamped.path } : {}),
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { jar.delete(name); },
  }),
}));

afterAll(async () => {
  const { prisma } = await import("@/lib/prisma");
  await prisma.$disconnect();
});
