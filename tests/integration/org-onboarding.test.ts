import { beforeAll, describe, expect, it } from "vitest";
import { POST as create } from "@/app/api/platform/organizations/route";
import { DELETE as removeSample } from "@/app/api/organization/sample-data/route";
import { DELETE as removeLogo, GET as getLogo, POST as uploadLogo } from "@/app/api/organization/logo/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs, type Role, type TestUser } from "./helpers";

/** New organizations start empty or with removable sample data; organizations upload their own logo. */
let home: Awaited<ReturnType<typeof createOrg>>;
let operator: TestUser;
const asUser = async (email: string) => {
  const u = await prisma.user.findFirstOrThrow({ where: { email } });
  return { id: u.id, email: u.email, name: u.displayName, organizationId: u.organizationId, role: u.role as Role };
};
const newOrg = async (sampleData: boolean) => {
  await signInAs(operator);
  const email = `admin-${sampleData ? "s" : "e"}-${home.tag}@it.invalid`;
  const r = await readJson<{ id: string }>(await create(request("/x", { body: { name: `Onboard ${sampleData ? "sample" : "empty"} ${home.tag}`, adminName: "Admin", adminEmail: email, modules: ["core", "network", "inventory"], sampleData } })));
  expect(r.status).toBe(201);
  return { id: r.body.id, admin: await asUser(email) };
};
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const upload = (bytes: Uint8Array, name = "logo.png", type = "image/png") => {
  const form = new FormData();
  form.set("logo", new File([bytes as unknown as BlobPart], name, { type }));
  return uploadLogo(request("/api/organization/logo", { body: form }));
};

beforeAll(async () => {
  home = await createOrg("Onboarding home");
  await prisma.organization.update({ where: { id: home.id }, data: { isPlatform: true } });
  const u = await prisma.user.create({ data: { organizationId: home.id, email: `op-${home.tag}@it.invalid`, displayName: "Operator", role: "PLATFORM_ADMIN", passwordHash: "x" } });
  operator = { id: u.id, email: u.email, name: u.displayName, organizationId: home.id, role: "PLATFORM_ADMIN" as Role };
});

describe("onboarding a new organization", () => {
  it("starts empty unless sample data is asked for", async () => {
    const { id } = await newOrg(false);
    expect(await prisma.asset.count({ where: { organizationId: id } })).toBe(0);
    expect(await prisma.inventoryItem.count({ where: { organizationId: id } })).toBe(0);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id } })).settings).not.toHaveProperty("sampleData");
  });

  it("loads a labelled sample and removes exactly it, leaving the organization's own records", async () => {
    const { id, admin } = await newOrg(true);
    expect(await prisma.asset.count({ where: { organizationId: id, code: { startsWith: "SAMPLE-" } } })).toBe(7);
    expect((await prisma.inventoryBalance.findMany({ where: { organizationId: id } })).map((b) => b.quantity.toString()).sort()).toEqual(["10", "2000", "25"]);
    // Their own records, added alongside the sample.
    const own = await prisma.asset.create({ data: { organizationId: id, code: "OWN-FAT-1", name: "Own FAT", type: "FAT", geometry: { type: "Point", coordinates: [3.4, 6.5] } } });
    const ownItem = await prisma.inventoryItem.create({ data: { organizationId: id, sku: "OWN-1", name: "Own cable", category: "Fibre", unit: "m" } });

    const eng = await prisma.user.create({ data: { organizationId: id, email: `eng-${home.tag}@it.invalid`, displayName: "Engineer", role: "ENGINEER", passwordHash: "x" } });
    await signInAs({ id: eng.id, email: eng.email, name: eng.displayName, organizationId: id, role: "ENGINEER" });
    expect((await removeSample())!.status).toBe(403);
    await signInAs(admin);
    expect((await removeSample())!.status).toBe(200);
    expect(await prisma.asset.findMany({ where: { organizationId: id }, select: { id: true } })).toEqual([{ id: own.id }]);
    expect(await prisma.inventoryItem.findMany({ where: { organizationId: id }, select: { id: true } })).toEqual([{ id: ownItem.id }]);
    expect(await prisma.inventoryLocation.count({ where: { organizationId: id } })).toBe(0);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id } })).settings).not.toHaveProperty("sampleData");
    expect(await prisma.auditEvent.count({ where: { organizationId: id, action: "SAMPLE_DATA_REMOVED" } })).toBe(1);
    expect((await removeSample())!.status).toBe(404); // nothing left to remove
  });
});

describe("organization logo", () => {
  it("an administrator uploads, replaces and removes it; only real PNG/JPEG/WebP up to 512 KB", async () => {
    await signInAs(home.users.ORG_ADMIN);
    expect((await getLogo())!.status).toBe(404);
    expect((await upload(png))!.status).toBe(200);
    const served = (await getLogo())!;
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png);
    // An SVG (or anything else) named .png is refused: the bytes decide, not the name.
    expect((await upload(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")))!.status).toBe(400);
    expect((await upload(new Uint8Array(600 * 1024).fill(0xff)))!.status).toBe(413);
    expect((await removeLogo())!.status).toBe(200);
    expect((await getLogo())!.status).toBe(404);
    expect(await prisma.auditEvent.count({ where: { organizationId: home.id, action: { in: ["ORGANIZATION_LOGO_UPDATED", "ORGANIZATION_LOGO_REMOVED"] } } })).toBe(2);
  });

  it("is changed by administrators only, and each organization sees its own", async () => {
    await signInAs(home.users.NOC_ENGINEER);
    expect((await upload(png))!.status).toBe(403);
    const other = await createOrg("Logo other");
    await signInAs(other.users.ORG_ADMIN);
    expect((await upload(png))!.status).toBe(200);
    await signInAs(home.users.NOC_ENGINEER);
    expect((await getLogo())!.status).toBe(404); // the other organization's logo is not ours
  });
});
