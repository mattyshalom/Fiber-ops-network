import { beforeAll, describe, expect, it } from "vitest";
import { GET as live } from "@/app/api/my/[orgId]/live/route";
import { POST as changePlanRoute, PUT as quotePlan } from "@/app/api/my/[orgId]/plan/route";
import { GET as speedGet, POST as speedPost } from "@/app/api/my/[orgId]/speedtest/route";
import { GET as myTicket, POST as myReply } from "@/app/api/my/[orgId]/tickets/[id]/route";
import { GET as myTickets, POST as myNewTicket } from "@/app/api/my/[orgId]/tickets/route";
import { POST as staffReplyRoute } from "@/app/api/billing/tickets/[id]/route";
import { GET as queue } from "@/app/api/billing/tickets/route";
import { POST as preview } from "@/app/api/billing/customers/[id]/preview/route";
import { CUSTOMER_COOKIE, setCustomerCookie } from "@/lib/billing/portal";
import { portalData } from "@/lib/billing/portal-data";
import { runBilling } from "@/lib/billing/run";
import { prisma } from "@/lib/prisma";
import { SignJWT } from "jose";
import { hkdfSync } from "node:crypto";
import { createOrg, params, readJson, request, signInAs, signOut } from "./helpers";

/** P9 customer page, part 2 (docs/p9-billing.md §18): plans, support, live traffic, speed test, outages. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const D = 86_400_000;
const jar = () => (globalThis as unknown as { __cookieJar: Map<string, string> }).__cookieJar;
async function signInCustomer(customerId: string) {
  signOut();
  const key = new Uint8Array(hkdfSync("sha256", process.env.SESSION_SECRET!, "thinknet-fiberops", "customer-portal-session-v1", 32));
  const token = await new SignJWT({ org: a.id, v: 1 }).setProtectedHeader({ alg: "HS256" }).setSubject(customerId).setAudience("customer-portal").setIssuedAt().setExpirationTime("1h").sign(key);
  await setCustomerCookie(token);
}
const my = (path: string, body?: unknown, method?: string) => request(`/api/my/${a.id}${path}`, body === undefined ? {} : { method: method ?? "POST", body });
const org = () => params({ orgId: a.id });

beforeAll(async () => {
  a = await createOrg("Portal plus");
  await prisma.organization.update({ where: { id: a.id }, data: { settings: { billing: { mode: "LIVE" } } } });
  const starter = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Starter", downloadKbps: 15000, uploadKbps: 15000, priceKobo: 1_375_000 } });
  const plus = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `PP-${a.tag}`, name: "Ada Obi" } });
  const other = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `PP2-${a.tag}`, name: "Bayo" } });
  const sub = await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: starter.id, username: `pp-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(Date.now() + 15 * D) } });
  Object.assign(ids, { starter: starter.id, plus: plus.id, ada: ada.id, other: other.id, sub: sub.id });
});

describe("changing plan from the customer page", () => {
  it("quotes and refuses an upgrade the wallet cannot cover, then upgrades now when it can", async () => {
    await signInCustomer(ids.ada);
    const q = await readJson<{ quote: { kind: string; chargeKobo: number }; text: string }>(await quotePlan(my("/plan", { subscriptionId: ids.sub, planId: ids.plus }, "PUT"), org()));
    expect(q.body.quote.kind).toBe("UPGRADE_NOW");
    expect(q.body.text).toMatch(/^Net Plus starts now\. You pay ₦[\d,]+ from your wallet for the 15 days left/);
    const refused = await readJson<{ shortKobo: number }>(await changePlanRoute(my("/plan", { subscriptionId: ids.sub, planId: ids.plus }), org()));
    expect(refused.status).toBe(402);
    expect(refused.body.shortKobo).toBe(q.body.quote.chargeKobo);
    await prisma.ledgerEntry.create({ data: { organizationId: a.id, customerId: ids.ada, kind: "PAYMENT", amountKobo: 1_000_000, description: "Top up", reference: `PP-${a.tag}`, method: "CASH" } });
    expect((await changePlanRoute(my("/plan", { subscriptionId: ids.sub, planId: ids.plus }), org()))!.status).toBe(200);
    const s = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(s.planId).toBe(ids.plus);
    expect(await prisma.ledgerEntry.findFirstOrThrow({ where: { customerId: ids.ada, kind: "RENEWAL" } })).toMatchObject({ amountKobo: -q.body.quote.chargeKobo });
    expect(await prisma.radiusAction.count({ where: { subscriptionId: ids.sub, kind: "COA" } })).toBe(1); // new speed in place
  });

  it("books a downgrade for the next renewal, which then charges the cheaper plan", async () => {
    const r = await readJson<{ text: string }>(await changePlanRoute(my("/plan", { subscriptionId: ids.sub, planId: ids.starter }), org()));
    expect(r.body.text).toMatch(/^Net Starter starts at your next renewal/);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).pendingPlanId).toBe(ids.starter);
    await prisma.ledgerEntry.create({ data: { organizationId: a.id, customerId: ids.ada, kind: "PAYMENT", amountKobo: 1_375_000, description: "Renewal money", reference: `PP2-${a.tag}`, method: "CASH" } });
    const paidUntil = (await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).paidUntil!;
    await runBilling(a.id, { trigger: "MANUAL", now: new Date(paidUntil.getTime() + 60_000) });
    const s = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(s).toMatchObject({ planId: ids.starter, pendingPlanId: null, status: "ACTIVE" });
    expect((await prisma.ledgerEntry.findFirstOrThrow({ where: { customerId: ids.ada, kind: "RENEWAL" }, orderBy: { id: "desc" } })).amountKobo).toBe(-1_375_000);
  });
});

describe("support requests", () => {
  it("the customer opens a request; staff see it waiting, reply; the customer sees the reply and answers", async () => {
    await signInCustomer(ids.ada);
    const created = await readJson<{ id: string }>(await myNewTicket(my("/tickets", { category: "PASSWORD", subject: "Change my Wi-Fi password", body: "Please set it to something new.", subscriptionId: ids.sub }), org()));
    expect(created.status).toBe(201);
    ids.ticket = created.body.id;
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const q = await readJson<{ tickets: Array<{ id: string; awaitingUs: boolean }> }>(await queue(request("/api/billing/tickets")));
    expect(q.body.tickets.find((t) => t.id === ids.ticket)).toMatchObject({ awaitingUs: true });
    const r = await readJson<{ status: string; told: string[] }>(await staffReplyRoute(request("/x", { method: "POST", body: { body: "Done — the new password is on its way by phone." } }), params({ id: ids.ticket })));
    expect(r.body).toEqual({ status: "WAITING_CUSTOMER", told: [] }); // no WhatsApp / e-mail configured in tests
    await signInCustomer(ids.ada);
    expect((await readJson<Array<{ id: string; unread: boolean }>>(await myTickets(my("/tickets"), org()))).body[0]).toMatchObject({ id: ids.ticket, unread: true });
    const thread = await readJson<{ messages: Array<{ author: string; by: string | null }> }>(await myTicket(my(`/tickets/${ids.ticket}`), params({ orgId: a.id, id: ids.ticket })));
    expect(thread.body.messages.map((m) => m.author)).toEqual(["CUSTOMER", "STAFF"]);
    expect(thread.body.messages[1].by).toBe(a.users.CUSTOMER_SUPPORT.name.split(" ")[0]); // first name only
    expect((await readJson<Array<{ unread: boolean }>>(await myTickets(my("/tickets"), org()))).body[0].unread).toBe(false);
    expect((await myReply(my(`/tickets/${ids.ticket}`, { body: "Thanks!" }), params({ orgId: a.id, id: ids.ticket })))!.status).toBe(200);
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: BigInt(ids.ticket) } })).status).toBe("OPEN");
  });

  it("keeps requests private, limits open ones, and staff previews cannot open them", async () => {
    await signInCustomer(ids.other);
    expect((await myTicket(my(`/tickets/${ids.ticket}`), params({ orgId: a.id, id: ids.ticket })))!.status).toBe(404);
    for (let i = 0; i < 5; i++) await myNewTicket(my("/tickets", { category: "OTHER", subject: `Question ${i}`, body: "Hello there" }), org());
    expect((await myNewTicket(my("/tickets", { category: "OTHER", subject: "One more", body: "Hello there" }), org()))!.status).toBe(429);
    await signInAs(a.users.NOC_ENGINEER);
    await preview(request("/x", { method: "POST" }), params({ id: ids.ada }));
    expect(jar().get(CUSTOMER_COOKIE)).toBeTruthy();
    expect((await myNewTicket(my("/tickets", { category: "OTHER", subject: "From preview", body: "Not allowed" }), org()))!.status).toBe(403);
  });
});

describe("live traffic, speed test, outages", () => {
  it("shows offline, then the open session with its average speed", async () => {
    await signInCustomer(ids.ada);
    expect((await readJson<Array<{ online: boolean }>>(await live(my("/live"), org()))).body).toEqual([expect.objectContaining({ online: false })]);
    await prisma.$executeRaw`INSERT INTO radius.radacct (acctsessionid, acctuniqueid, username, nasipaddress, acctstarttime, acctupdatetime, acctinputoctets, acctoutputoctets, framedipaddress)
      VALUES ('l1', ${`l1-${a.tag}`}, ${`pp-${a.tag}`}, '10.1.1.1'::inet, now() - interval '100 seconds', now(), 25000000, 125000000, '100.64.9.9'::inet)`;
    const res = await readJson<Array<{ online: boolean; averageDownBps: number; ip: string; live: unknown }>>(await live(my("/live"), org()));
    expect(res.body[0]).toMatchObject({ online: true, ip: "100.64.9.9", live: null });
    expect(res.body[0].averageDownBps).toBeGreaterThan(9_000_000); // 125 MB in ~100 s ≈ 10 Mb/s
  });

  it("serves the speed test only to signed-in customers", async () => {
    expect((await speedGet(my("/speedtest?ping=1"), org()))!.status).toBe(204);
    const down = await speedGet(my("/speedtest?mb=2"), org());
    expect(down!.headers.get("Content-Length")).toBe(String(2 * 1024 * 1024));
    expect((await down!.arrayBuffer()).byteLength).toBe(2 * 1024 * 1024);
    const up = await readJson<{ bytes: number }>(await speedPost(new Request(`http://x/api/my/${a.id}/speedtest`, { method: "POST", body: new Uint8Array(300_000) }), org()));
    expect(up.body.bytes).toBe(300_000);
    signOut();
    expect((await speedGet(my("/speedtest?ping=1"), org()))!.status).toBe(401);
  });

  it("tells the customer about an open incident affecting them", async () => {
    const region = await prisma.region.create({ data: { organizationId: a.id, name: `R ${a.tag}` } });
    const asset = await prisma.asset.create({ data: { organizationId: a.id, code: `CL-${a.tag}`, name: "Closure", type: "CLOSURE", status: "INSTALLED", geometry: { type: "Point", coordinates: [3.6, 6.7] } } });
    await prisma.incident.create({ data: { organizationId: a.id, assetId: asset.id, regionId: region.id, title: "Fibre cut on Ikorodu Road", description: "Crew dispatched", category: "CABLE_DAMAGE", severity: "HIGH", customers: { create: [{ organizationId: a.id, customerId: ids.ada }] } } });
    const d = await portalData(a.id, ids.ada);
    expect(d.outages).toEqual([expect.objectContaining({ title: "Fibre cut on Ikorodu Road" })]);
    expect(d.services[0].periodStart).toBeTruthy(); // for the progress bar
  });
});
