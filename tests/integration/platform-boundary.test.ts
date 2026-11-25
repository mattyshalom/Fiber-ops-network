import { beforeAll, describe, expect, it } from "vitest";
import { GET as list, POST as create } from "@/app/api/platform/organizations/route";
import { PATCH as update } from "@/app/api/platform/organizations/[id]/route";
import { PATCH as changeStaff } from "@/app/api/incidents/routing/route";
import { isPlatformOperator } from "@/lib/platform";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs, type Role, type TestUser } from "./helpers";

/** An ISP using the platform can never reach the platform console or make itself a platform operator. */
let platform: Awaited<ReturnType<typeof createOrg>>;
let isp: Awaited<ReturnType<typeof createOrg>>;
let operator: TestUser;
let ispWithRole: TestUser;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const user = async (orgId: string, email: string, role: string): Promise<TestUser> => {
  const u = await prisma.user.create({ data: { organizationId: orgId, email, displayName: email, role, passwordHash: "x" } });
  return { id: u.id, email: u.email, name: u.displayName, organizationId: orgId, role: role as Role };
};

beforeAll(async () => {
  platform = await createOrg("Boundary platform");
  await prisma.organization.update({ where: { id: platform.id }, data: { isPlatform: true } });
  operator = await user(platform.id, `op-${platform.tag}@it.invalid`, "PLATFORM_ADMIN");
  isp = await createOrg("Boundary ISP");
  // An ISP account carrying the role (e.g. promoted before this rule): it must give nothing.
  ispWithRole = await user(isp.id, `stray-${isp.tag}@it.invalid`, "PLATFORM_ADMIN");
});

describe("platform boundary", () => {
  it("the platform operator in the platform organization reaches the console", async () => {
    expect(await isPlatformOperator(operator)).toBe(true);
    await signInAs(operator);
    expect((await list())!.status).toBe(200);
  });

  it("an ISP's admins, staff, and even a platform-role account in an ISP get nothing", async () => {
    for (const u of [isp.users.ORG_ADMIN, isp.users.NOC_ENGINEER, ispWithRole]) {
      expect(await isPlatformOperator(u)).toBe(false);
      await signInAs(u);
      expect((await list())!.status).toBe(403);
      expect((await create(request("/x", { body: { name: `Sneaky ${isp.tag}`, adminName: "X", adminEmail: `x-${isp.tag}@it.invalid`, modules: [] } })))!.status).toBe(403);
      expect((await update(request("/x", { method: "PATCH", body: { modules: ["core"] } }), ctx(platform.id)))!.status).toBe(403);
    }
    expect(await prisma.organization.count({ where: { name: `Sneaky ${isp.tag}` } })).toBe(0);
  });

  it("an ISP admin cannot give anyone the platform role from staff management", async () => {
    await signInAs(isp.users.ORG_ADMIN);
    const r = await readJson(await changeStaff(request("/api/incidents/routing", { method: "PATCH", body: { userId: isp.users.ENGINEER.id, role: "PLATFORM_ADMIN" } })));
    expect(r.status).toBe(400);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: isp.users.ENGINEER.id } })).role).toBe("ENGINEER");
  });

  it("a suspended platform organization loses the console; it cannot be suspended from the console", async () => {
    await signInAs(operator);
    expect((await update(request("/x", { method: "PATCH", body: { suspended: true } }), ctx(platform.id)))!.status).toBe(409);
    await prisma.organization.update({ where: { id: platform.id }, data: { suspendedAt: new Date() } });
    expect(await isPlatformOperator(operator)).toBe(false);
    await prisma.organization.update({ where: { id: platform.id }, data: { suspendedAt: null } });
  });
});
