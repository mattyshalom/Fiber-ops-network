import { beforeAll, describe, expect, it } from "vitest";
import { GET as findCustomers } from "@/app/api/billing/customers/route";
import { GET as desk } from "@/app/api/billing/desk/customers/[id]/route";
import { clearModuleCache } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Support desk: one customer on one screen (docs/p11-modules.md §8, slice M4c). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;

type View = {
  customer: { name: string; telegram: boolean; telegramChatId?: string };
  services: Array<{ username: string; plan: string; status: string; online: unknown }>;
  check: { state: string; tone: string };
  balanceKobo: number;
  ont: { status: string; olt: string } | null;
  tickets: Array<{ id: string; awaitingUs: boolean }>;
  incidents: Array<{ title: string }>;
  modules: { monitoring: boolean; incidents: boolean };
};
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  a = await createOrg("Desk A");
  b = await createOrg("Desk B");
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  ids.ada = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `DK-${a.tag}`, name: "Ada Obi", phone: "08031234567", telegramChatId: `dk-${a.tag}` } })).id;
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ids.ada, planId: plan.id, username: `desk-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(Date.now() + 5 * 86_400_000) } });
  await prisma.ledgerEntry.create({ data: { organizationId: a.id, customerId: ids.ada, kind: "PAYMENT", amountKobo: 500_000, description: "Cash", method: "CASH", reference: `DK-${a.tag}` } });
  const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", managementIp: "10.200.1.1", state: "UP" } });
  await prisma.nmsOnt.create({ data: { organizationId: a.id, deviceId: olt.id, ponIfIndex: 1, ontId: 7, customerId: ids.ada, status: "OFFLINE", lastDownCause: "DYING_GASP", matchedBy: "MANUAL" } });
  await prisma.supportTicket.create({ data: { organizationId: a.id, customerId: ids.ada, category: "CONNECTION", subject: "No internet since morning" } });
  await prisma.incident.create({ data: { organizationId: a.id, title: "Fibre cut on Allen Avenue", description: "Several customers down.", severity: "HIGH", customers: { create: [{ organizationId: a.id, customerId: ids.ada }] } } });
  ids.other = (await prisma.customer.create({ data: { organizationId: b.id, accountRef: `DK-${b.tag}`, name: "Bayo Ade" } })).id;
});

describe("support desk", () => {
  it("shows the customer's check, services, ONT, wallet, requests and incidents", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<View>(await desk(request("/x"), ctx(ids.ada)));
    expect(r.status).toBe(200);
    expect(r.body.customer).toMatchObject({ name: "Ada Obi", telegram: true });
    expect(r.body.customer.telegramChatId).toBeUndefined(); // the chat id itself is not shown
    expect(r.body.services).toEqual([expect.objectContaining({ username: `desk-${a.tag}`, plan: "Net Plus", status: "ACTIVE", online: null })]);
    expect(r.body.check).toMatchObject({ state: "AREA_FAULT", tone: "bad" }); // the open incident wins
    expect(r.body.balanceKobo).toBe(500_000);
    expect(r.body.ont).toMatchObject({ status: "OFFLINE", olt: `OLT-${a.tag}` });
    expect(r.body.tickets).toEqual([expect.objectContaining({ awaitingUs: true })]);
    expect(r.body.incidents.map((i) => i.title)).toEqual(["Fibre cut on Allen Avenue"]);
  });

  it("finds customers by PPPoE user name too", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<Array<{ id: string }>>(await findCustomers(request(`/api/billing/customers?q=desk-${a.tag}`)));
    expect(r.body.map((c) => c.id)).toEqual([ids.ada]);
  });

  it("leaves out what the organization's modules do not cover", async () => {
    await prisma.organization.update({ where: { id: a.id }, data: { modules: ["core", "subscribers"] } });
    clearModuleCache(a.id);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const r = await readJson<View>(await desk(request("/x"), ctx(ids.ada)));
    expect(r.body.modules).toEqual({ monitoring: false, incidents: false });
    expect(r.body.ont).toBeNull();
    expect(r.body.incidents).toEqual([]);
    expect(r.body.check.state).not.toBe("AREA_FAULT");
  });

  it("only this organization's customers, and not for roles without subscriber access", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await desk(request("/x"), ctx(ids.other)))!.status).toBe(404);
    await signInAs(a.users.ENGINEER);
    expect((await desk(request("/x"), ctx(ids.ada)))!.status).toBe(403);
  });
});
