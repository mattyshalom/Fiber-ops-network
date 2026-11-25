import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET as billingCustomers, POST as createBillingCustomer } from "@/app/api/billing/customers/route";
import { POST as adjust } from "@/app/api/billing/customers/[id]/adjustments/route";
import { POST as pay } from "@/app/api/billing/customers/[id]/payments/route";
import { POST as createPlan } from "@/app/api/billing/plans/route";
import { GET as billingReports } from "@/app/api/billing/reports/route";
import { GET as chatChannels } from "@/app/api/chat/channels/route";
import { GET as joinInfo } from "@/app/api/join/[orgId]/route";
import { GET as projects } from "@/app/api/projects/route";
import { sendDueDigests } from "@/lib/billing/digest";
import { clearModuleCache, hasModule, moduleForApiPath, orgModules, orgsWithModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { createOrg, request, setRequestPath, signInAs } from "./helpers";

/** Modules per organization (docs/p11-modules.md, slice M1) and the Accounts role. */
let full: Awaited<ReturnType<typeof createOrg>>;
let mapsOnly: Awaited<ReturnType<typeof createOrg>>;
let customerId = "";

beforeAll(async () => {
  full = await createOrg("Modules full");
  mapsOnly = await createOrg("Modules maps only");
  await prisma.organization.update({ where: { id: mapsOnly.id }, data: { modules: ["core", "network", "inventory"] } });
  clearModuleCache();
  customerId = (await prisma.customer.create({ data: { organizationId: full.id, accountRef: `MOD-${full.tag}`, name: "Ada Obi" } })).id;
});

afterEach(() => setRequestPath(null));

describe("module helper", () => {
  it("maps API paths to modules", () => {
    expect(moduleForApiPath("/api/projects")).toBe("network");
    expect(moduleForApiPath("/api/nms/devices/1")).toBe("monitoring");
    expect(moduleForApiPath("/api/billing/customers")).toBe("subscribers");
    expect(moduleForApiPath("/api/my/x/status")).toBe("subscribers");
    expect(moduleForApiPath("/api/p5/webhooks")).toBe("integrations");
    expect(moduleForApiPath("/api/p5/otdr/traces")).toBe("insights");
    expect(moduleForApiPath("/api/audit")).toBe("core");
    expect(moduleForApiPath("/api/auth/login")).toBe("core");
  });

  it("new organizations get every module; core is always on", async () => {
    expect(await orgModules(full.id)).toEqual(["core", "network", "inventory", "incidents", "monitoring", "subscribers", "chat", "kpi", "insights", "integrations"]);
    expect(await orgModules(mapsOnly.id)).toEqual(["core", "network", "inventory"]);
    expect(await hasModule(mapsOnly.id, "core")).toBe(true);
    expect(await hasModule(mapsOnly.id, "subscribers")).toBe(false);
    const withBilling = await orgsWithModule("subscribers");
    expect(withBilling).toContain(full.id);
    expect(withBilling).not.toContain(mapsOnly.id);
  });
});

describe("enforcement", () => {
  it("a module's API answers 404 for an organization without it", async () => {
    await signInAs(mapsOnly.users.ORG_ADMIN);
    expect((await billingCustomers(request("/api/billing/customers")))!.status).toBe(404);
    expect((await chatChannels())!.status).toBe(404);
    await signInAs(full.users.ORG_ADMIN);
    expect((await billingCustomers(request("/api/billing/customers")))!.status).toBe(200);
  });

  it("routes without their own check are stopped by the stamped path", async () => {
    await prisma.organization.update({ where: { id: mapsOnly.id }, data: { modules: ["core", "inventory"] } });
    clearModuleCache(mapsOnly.id);
    await signInAs(mapsOnly.users.ORG_ADMIN);
    setRequestPath("/api/projects");
    const off = (await projects(request("/api/projects")))!;
    expect(off.status).toBe(404);
    expect((await off.json()).error).toMatch(/not part of your organization's plan/);
    await signInAs(full.users.ORG_ADMIN);
    expect((await projects(request("/api/projects")))!.status).toBe(200);
    await prisma.organization.update({ where: { id: mapsOnly.id }, data: { modules: ["core", "network", "inventory"] } });
    clearModuleCache(mapsOnly.id);
  });

  it("public sign-up page is not available without subscribers", async () => {
    const res = await joinInfo(request(`/api/join/${mapsOnly.id}`), { params: Promise.resolve({ orgId: mapsOnly.id }) });
    expect(res!.status).toBe(404);
  });

  it("workers skip organizations without the module", async () => {
    await prisma.organization.update({ where: { id: mapsOnly.id }, data: { settings: { billingDigest: { enabled: true, at: "00:00", toAdmins: true, groupIds: [] } } } });
    const results = await sendDueDigests(new Date(), async () => {});
    expect(results.some((r) => r.organizationId === mapsOnly.id)).toBe(false);
  });
});

describe("Accounts role", () => {
  it("sees subscribers, records payments, adjusts, reads reports", async () => {
    await signInAs(full.users.ACCOUNTS);
    expect((await billingCustomers(request("/api/billing/customers")))!.status).toBe(200);
    const ctx = { params: Promise.resolve({ id: customerId }) };
    expect((await pay(request("/x", { body: { amountKobo: 500_000, method: "CASH", reference: `ACC-${full.tag}` } }), ctx))!.status).toBe(201);
    expect((await adjust(request("/x", { body: { amountKobo: -100_000, reason: "Refund of double payment", kind: "REFUND" } }), { params: Promise.resolve({ id: customerId }) }))!.status).toBe(201);
    expect((await billingReports(request("/api/billing/reports?month=2026-11")))!.status).toBe(200);
  });

  it("cannot change subscribers, plans or routers", async () => {
    await signInAs(full.users.ACCOUNTS);
    expect((await createBillingCustomer(request("/x", { body: { accountRef: "X1", name: "Nope" } })))!.status).toBe(403);
    expect((await createPlan(request("/x", { body: { name: "Cheap", downloadKbps: 1000, uploadKbps: 1000, priceKobo: 100 } })))!.status).toBe(403);
  });

  it("Customer Support still records payments but not adjustments or reports", async () => {
    await signInAs(full.users.CUSTOMER_SUPPORT);
    expect((await pay(request("/x", { body: { amountKobo: 200_000, method: "CASH", reference: `CS-${full.tag}` } }), { params: Promise.resolve({ id: customerId }) }))!.status).toBe(201);
    expect((await adjust(request("/x", { body: { amountKobo: 100, reason: "Not allowed here" } }), { params: Promise.resolve({ id: customerId }) }))!.status).toBe(403);
    expect((await billingReports(request("/api/billing/reports?month=2026-11")))!.status).toBe(403);
  });
});
