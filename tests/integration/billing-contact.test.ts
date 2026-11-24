import { beforeAll, describe, expect, it } from "vitest";
import { GET, PUT } from "@/app/api/billing/contact/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Support phone and e-mail shown on customer pages (docs/setup-guide.md §19). */
let a: Awaited<ReturnType<typeof createOrg>>;
const put = (body: Record<string, unknown>) => PUT(request("/api/billing/contact", { method: "PUT", body }));

beforeAll(async () => { a = await createOrg("Support contact"); });

describe("support contact", () => {
  it("is changed by administrators only", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await readJson(await GET())).body).toEqual({ supportPhone: null, supportEmail: null });
    expect((await put({ supportPhone: "0700", supportEmail: "" }))!.status).toBe(403);
  });

  it("saves, keeps other settings, is audited, and clears with empty values", async () => {
    await signInAs(a.users.ORG_ADMIN);
    await prisma.organization.update({ where: { id: a.id }, data: { settings: { billing: { mode: "DRY_RUN" } } } });
    const res = await readJson(await put({ supportPhone: " +234 700 123 4567 ", supportEmail: "help@example.test" }));
    expect(res.body).toEqual({ supportPhone: "+234 700 123 4567", supportEmail: "help@example.test" });
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: a.id } });
    expect(org.settings).toEqual({ billing: { mode: "DRY_RUN" }, supportPhone: "+234 700 123 4567", supportEmail: "help@example.test" });
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "SUPPORT_CONTACT_SAVED" } })).toBe(1);
    await put({ supportPhone: "", supportEmail: "" });
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: a.id } })).settings).toEqual({ billing: { mode: "DRY_RUN" } });
  });

  it("refuses bad values", async () => {
    expect((await put({ supportPhone: "call me", supportEmail: "" }))!.status).toBe(400);
    expect((await put({ supportPhone: "", supportEmail: "not-an-email" }))!.status).toBe(400);
  });
});
