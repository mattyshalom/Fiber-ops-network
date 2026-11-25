import { beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { GET as list, POST as create } from "@/app/api/platform/organizations/route";
import { PATCH as update } from "@/app/api/platform/organizations/[id]/route";
import { requireSession } from "@/lib/api";
import { hasModule, orgsWithModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs, type Role } from "./helpers";

/** Platform console (docs/p11-modules.md §7, slice M2). */
let home: Awaited<ReturnType<typeof createOrg>>;
let operator: { id: string; email: string; name: string; organizationId: string; role: Role };
let newOrgId = "";
let newAdmin = { email: "", password: "" };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  home = await createOrg("Platform home");
  await prisma.organization.update({ where: { id: home.id }, data: { isPlatform: true } });
  const u = await prisma.user.create({ data: { organizationId: home.id, email: `operator-${home.tag}@it.invalid`, displayName: "Operator", role: "PLATFORM_ADMIN", passwordHash: "x" } });
  operator = { id: u.id, email: u.email, name: u.displayName, organizationId: home.id, role: "PLATFORM_ADMIN" as Role };
});

describe("platform console", () => {
  it("is for the platform operator only", async () => {
    await signInAs(home.users.ORG_ADMIN);
    expect((await list())!.status).toBe(403);
    expect((await create(request("/x", { body: { name: "X org", adminName: "X", adminEmail: "x@it.invalid", modules: [] } })))!.status).toBe(403);
  });

  it("adds an organization with its first administrator and a one-time password", async () => {
    await signInAs(operator);
    const email = `first-admin-${home.tag}@it.invalid`;
    const r = await readJson<{ id: string; password: string; admin: { email: string } }>(await create(request("/x", { body: { name: `Ilorin Fibre ${home.tag}`, adminName: "Bola", adminEmail: email.toUpperCase(), modules: ["network", "monitoring"] } })));
    expect(r.status).toBe(201);
    expect(r.body.admin.email).toBe(email);
    expect(r.body.password).toHaveLength(16);
    newOrgId = r.body.id; newAdmin = { email, password: r.body.password };
    expect(await hasModule(newOrgId, "monitoring")).toBe(true);
    expect(await hasModule(newOrgId, "subscribers")).toBe(false);
    const admin = await prisma.user.findFirstOrThrow({ where: { email } });
    expect({ role: admin.role, forced: admin.passwordSetByAdmin, org: admin.organizationId }).toEqual({ role: "ORG_ADMIN", forced: true, org: newOrgId });
    expect((await login(request("/api/auth/login", { body: newAdmin })))!.status).toBe(200);
    // Same e-mail again
    await signInAs(operator);
    expect((await create(request("/x", { body: { name: "Again", adminName: "Bola", adminEmail: email, modules: [] } })))!.status).toBe(409);
  });

  it("lists organizations with modules and counts", async () => {
    await signInAs(operator);
    const r = await readJson<{ organizations: Array<{ id: string; modules: string[]; counts: { users: number } }> }>(await list());
    const mine = r.body.organizations.find((o) => o.id === newOrgId)!;
    expect(mine.modules).toEqual(["core", "network", "monitoring"]);
    expect(mine.counts.users).toBe(1);
    expect(r.body.organizations.find((o) => o.id === home.id)!.counts.users).toBe(8);
  });

  it("switches modules on and off, with audit", async () => {
    await signInAs(operator);
    expect((await update(request("/x", { method: "PATCH", body: { modules: ["network", "subscribers"] } }), ctx(newOrgId)))!.status).toBe(200);
    expect(await hasModule(newOrgId, "subscribers")).toBe(true);
    expect(await hasModule(newOrgId, "monitoring")).toBe(false);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { organizationId: newOrgId, action: "PLATFORM_MODULES_CHANGED" } });
    expect((audit.details as { label: string }).label).toContain("Switched on: Subscribers & billing; Switched off: Network monitoring (NOC)");
    expect(audit.actorId).toBe(operator.id);
    expect((await update(request("/x", { method: "PATCH", body: { modules: ["teleport"] } }), ctx(newOrgId)))!.status).toBe(400);
  });

  it("suspends: no sign-in, sessions end, modules and workers stop; resume brings it back", async () => {
    const admin = await prisma.user.findFirstOrThrow({ where: { email: newAdmin.email } });
    await signInAs({ id: admin.id, email: admin.email, name: admin.displayName, organizationId: newOrgId, role: "ORG_ADMIN" });
    expect((await requireSession()).session).not.toBeNull();

    await signInAs(operator);
    expect((await update(request("/x", { method: "PATCH", body: { suspended: true, reason: "Unpaid invoice" } }), ctx(newOrgId)))!.status).toBe(200);
    expect(await hasModule(newOrgId, "subscribers")).toBe(false);
    expect(await orgsWithModule("subscribers")).not.toContain(newOrgId);
    expect((await login(request("/api/auth/login", { body: newAdmin })))!.status).toBe(403);
    await signInAs({ id: admin.id, email: admin.email, name: admin.displayName, organizationId: newOrgId, role: "ORG_ADMIN" }).catch(() => {});
    expect((await requireSession()).session).toBeNull();

    await signInAs(operator);
    expect((await update(request("/x", { method: "PATCH", body: { suspended: false } }), ctx(newOrgId)))!.status).toBe(200);
    expect(await hasModule(newOrgId, "subscribers")).toBe(true);
    expect((await login(request("/api/auth/login", { body: newAdmin })))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: newOrgId, action: { in: ["PLATFORM_ORGANIZATION_SUSPENDED", "PLATFORM_ORGANIZATION_RESUMED"] } } })).toBe(2);
  });

  it("the operator cannot suspend their own organization", async () => {
    await signInAs(operator);
    expect((await update(request("/x", { method: "PATCH", body: { suspended: true } }), ctx(home.id)))!.status).toBe(409);
  });
});
