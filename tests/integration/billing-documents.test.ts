import { beforeAll, describe, expect, it } from "vitest";
import { hkdfSync } from "node:crypto";
import { SignJWT } from "jose";
import { POST as charge } from "@/app/api/billing/customers/[id]/charges/route";
import { POST as pay } from "@/app/api/billing/customers/[id]/payments/route";
import { GET as staffStatement } from "@/app/api/billing/customers/[id]/statement/route";
import { GET as staffDoc } from "@/app/api/billing/documents/[entryId]/route";
import { GET as docSettings, PUT as putDocSettings } from "@/app/api/billing/documents/route";
import { PUT as putSettings } from "@/app/api/billing/settings/route";
import { GET as termsGet, POST as termsPost } from "@/app/api/billing/subscriptions/[id]/terms/route";
import { POST as applyPhone } from "@/app/api/billing/tickets/[id]/apply/route";
import { GET as myDoc } from "@/app/api/my/[orgId]/documents/[entryId]/route";
import { GET as myStatement } from "@/app/api/my/[orgId]/statement/route";
import { POST as myTerm } from "@/app/api/my/[orgId]/term/route";
import { POST as myNewTicket } from "@/app/api/my/[orgId]/tickets/route";
import { setCustomerCookie } from "@/lib/billing/portal";
import { portalData } from "@/lib/billing/portal-data";
import { runBilling } from "@/lib/billing/run";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs, signOut } from "./helpers";

/** T9: terms, discounts, one-off charges, invoices / receipts / statements as PDF, portal requests. */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const H = 3_600_000;
const PRICE = 2_280_000;
const post = (body: unknown) => request("/x", { method: "POST", body });
async function signInCustomer(orgId: string, customerId: string) {
  signOut();
  const key = new Uint8Array(hkdfSync("sha256", process.env.SESSION_SECRET!, "thinknet-fiberops", "customer-portal-session-v1", 32));
  await setCustomerCookie(await new SignJWT({ org: orgId, v: 1 }).setProtectedHeader({ alg: "HS256" }).setSubject(customerId).setAudience("customer-portal").setIssuedAt().setExpirationTime("1h").sign(key));
}
const pdfText = async (r: Response) => Buffer.from(await r.arrayBuffer()).toString("latin1");
const hexOf = (s: string) => Buffer.from(s, "latin1").toString("hex");

beforeAll(async () => {
  a = await createOrg("Billing docs");
  b = await createOrg("Billing docs other");
  await prisma.organization.update({ where: { id: a.id }, data: { settings: { billing: { mode: "LIVE" } } } });
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: PRICE } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `BD-${a.tag}`, name: "Ada Obi", phone: "08031234567", address: "12 Fibre Close" } });
  const other = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `BD2-${a.tag}`, name: "Bayo" } });
  const sub = await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `bd-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(Date.now() - H) } });
  Object.assign(ids, { plan: plan.id, ada: ada.id, other: other.id, sub: sub.id });
});

describe("terms and discounts", () => {
  it("administrators set the term discounts; customers and support choose the term; it applies at the next renewal", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await readJson(await putSettings(request("/x", { method: "PUT", body: { termDiscount3: 5, termDiscount12: 10 } })))).body).toMatchObject({ termDiscount3: 5, termDiscount12: 10, mode: "LIVE" });
    const t = await readJson<{ options: Array<{ months: number; amountKobo: number }> }>(await termsGet(request("/x"), params({ id: ids.sub })));
    expect(t.body.options.map((o) => [o.months, o.amountKobo])).toEqual([[1, PRICE], [3, Math.round(PRICE * 3 * 0.95)], [12, Math.round(PRICE * 12 * 0.9)]]);
    await signInCustomer(a.id, ids.ada);
    expect((await myTerm(request("/x", { method: "POST", body: { subscriptionId: ids.sub, termMonths: 2 } }), params({ orgId: a.id })))!.status).toBe(400);
    expect((await readJson(await myTerm(request("/x", { method: "POST", body: { subscriptionId: ids.sub, termMonths: 3 } }), params({ orgId: a.id })))).body).toEqual({ changed: true });
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } })).termMonths).toBe(3);
  });

  it("only administrators give a discount, with a reason; support cannot", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await termsPost(post({ action: "discount", percent: 10, reason: "Loyal" }), params({ id: ids.sub })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await termsPost(post({ action: "discount", percent: 10 }), params({ id: ids.sub })))!.status).toBe(400);
    expect((await termsPost(post({ action: "discount", percent: 10, reason: "Church partner", until: "2099-12-31" }), params({ id: ids.sub })))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "BILLING_DISCOUNT_SET" } })).toBe(1);
  });

  it("a payment renews 3 months at the discounted price; the renewal is an invoice, the payment a receipt", async () => {
    const due = Math.round(PRICE * 3 * 0.95 * 0.9);
    await signInAs(a.users.ORG_ADMIN);
    expect((await pay(post({ amountKobo: due, method: "TRANSFER", reference: `T9-${a.tag}` }), params({ id: ids.ada })))!.status).toBe(201);
    await runBilling(a.id, { trigger: "MANUAL" });
    const renewal = await prisma.ledgerEntry.findFirstOrThrow({ where: { customerId: ids.ada, kind: "RENEWAL" } });
    expect(renewal).toMatchObject({ amountKobo: -due, docNumber: 1, vatPercent: 7.5 });
    expect(renewal.description).toMatch(/× 3 months.*5 % for 3 months, 10 % personal discount/);
    const payment = await prisma.ledgerEntry.findFirstOrThrow({ where: { customerId: ids.ada, kind: "PAYMENT" } });
    expect(payment.docNumber).toBe(1);
    const sub = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(sub.status).toBe("ACTIVE");
    expect(sub.paidUntil!.getTime() - renewal.periodFrom!.getTime()).toBeGreaterThan(88 * 24 * H);
  });
});

describe("charges and documents", () => {
  it("equipment is charged by Accounts or administrators, with its own invoice number", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await charge(post({ category: "EQUIPMENT", description: "ONU HG8546M", amountKobo: 2_500_000 }), params({ id: ids.ada })))!.status).toBe(403);
    await signInAs(a.users.ACCOUNTS);
    const r = await readJson<{ id: string; docNumber: number }>(await charge(post({ category: "EQUIPMENT", description: "ONU HG8546M", serial: "HWTC1234ABCD", amountKobo: 2_500_000, vatPercent: 7.5 }), params({ id: ids.ada })));
    expect(r).toMatchObject({ status: 201, body: { docNumber: 2 } });
    ids.fee = r.body.id;
    expect(await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: BigInt(r.body.id) } })).toMatchObject({ kind: "FEE", amountKobo: -2_500_000, description: "Equipment: ONU HG8546M (serial HWTC1234ABCD)" });
  });

  it("invoices show the organization's details, VAT and the number; receipts the payment", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await putDocSettings(request("/x", { method: "PUT", body: { legalName: "Test Fibre Ltd", taxId: "12345678-0001", invoicePrefix: "inv" } })))!.status).toBe(400);
    expect((await putDocSettings(request("/x", { method: "PUT", body: { legalName: "Test Fibre Ltd", taxId: "12345678-0001", bankDetails: "Bank X, Test Fibre Ltd, 0123456789" } })))!.status).toBe(200);
    expect((await readJson(await docSettings())).body).toMatchObject({ legalName: "Test Fibre Ltd", invoicePrefix: "INV" });
    const inv = await staffDoc(request(`/x/${ids.fee}`), params({ entryId: ids.fee }));
    expect(inv.headers.get("content-type")).toBe("application/pdf");
    expect(inv.headers.get("content-disposition")).toMatch(/INV-000002\.pdf/);
    const text = await pdfText(inv);
    for (const s of ["INVOICE", "INV-000002", "Test Fibre Ltd", "TIN 12345678-0001", "VAT 7.5 %", "NGN 25,000.00", "Ada Obi"]) expect(text).toContain(hexOf(s));
    const payment = await prisma.ledgerEntry.findFirstOrThrow({ where: { customerId: ids.ada, kind: "PAYMENT" } });
    const rct = await pdfText(await staffDoc(request("/x"), params({ entryId: payment.id.toString() })));
    expect(rct).toContain(hexOf("RCT-000001"));
    expect(rct).toContain(hexOf(`reference T9-${a.tag}`));
  });

  it("the statement lists every entry with a running balance", async () => {
    const r = await staffStatement(request(`/x?months=1`), params({ id: ids.ada }));
    expect(r.status).toBe(200);
    const text = await pdfText(r);
    expect(text).toContain(hexOf("STATEMENT"));
    expect(text).toContain(hexOf("Closing balance"));
    expect(text).toContain(hexOf("NGN -25,000.00"));
  });

  it("customers get only their own documents; another organization nothing", async () => {
    await signInCustomer(a.id, ids.other);
    expect((await myDoc(request("/x"), params({ orgId: a.id, entryId: ids.fee })))!.status).toBe(404);
    await signInCustomer(a.id, ids.ada);
    expect((await myDoc(request("/x"), params({ orgId: a.id, entryId: ids.fee })))!.status).toBe(200);
    expect((await myStatement(request(`/api/my/${a.id}/statement?months=3`), params({ orgId: a.id })))!.status).toBe(200);
    await signInAs(b.users.ORG_ADMIN);
    expect((await staffDoc(request("/x"), params({ entryId: ids.fee })))!.status).toBe(404);
    const d = await portalData(a.id, ids.ada);
    expect(d.entries.find((e) => e.id === ids.fee)?.document).toEqual({ kind: "INVOICE", number: "INV-000002" });
    expect(d.services[0]).toMatchObject({ termMonths: 3, discountPercent: 10 });
  });
});

describe("contact and relocation requests from the portal", () => {
  it("a phone change is a request staff apply; a second one waits", async () => {
    await signInCustomer(a.id, ids.ada);
    expect((await myNewTicket(request("/x", { method: "POST", body: { category: "PHONE_CHANGE", subject: "Please change my phone number", body: "New SIM", phone: "12" } }), params({ orgId: a.id })))!.status).toBe(400);
    const t = await readJson<{ id: string }>(await myNewTicket(request("/x", { method: "POST", body: { category: "PHONE_CHANGE", subject: "Please change my phone number", body: "New SIM", phone: "0809 765 4321" } }), params({ orgId: a.id })));
    expect(t.status).toBe(201);
    expect((await myNewTicket(request("/x", { method: "POST", body: { category: "PHONE_CHANGE", subject: "Please change my phone number", body: "again", phone: "08097654321" } }), params({ orgId: a.id })))!.status).toBe(409);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ids.ada } })).phone).toBe("08031234567");
    await signInAs(a.users.ENGINEER);
    expect((await applyPhone(post({}), params({ id: t.body.id })))!.status).toBe(403);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await applyPhone(post({}), params({ id: t.body.id })))!.status).toBe(200);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ids.ada } })).phone).toBe("0809 765 4321");
    expect((await applyPhone(post({}), params({ id: t.body.id })))!.status).toBe(409);
    expect(await prisma.supportTicket.findUniqueOrThrow({ where: { id: BigInt(t.body.id) } })).toMatchObject({ status: "RESOLVED", appliedAt: expect.any(Date) });
  });

  it("a relocation request keeps the new address for staff", async () => {
    await signInCustomer(a.id, ids.ada);
    const t = await readJson<{ id: string }>(await myNewTicket(request("/x", { method: "POST", body: { category: "RELOCATION", subject: "Please move my connection", body: "Moving next month", address: "4 New Estate Road, Ibadan", preferredDate: "2027-01-10" } }), params({ orgId: a.id })));
    expect((await prisma.supportTicket.findUniqueOrThrow({ where: { id: BigInt(t.body.id) } })).meta).toEqual({ address: "4 New Estate Road, Ibadan", preferredDate: "2027-01-10" });
  });

  it("installation progress shows on the portal for a customer still being connected", async () => {
    await prisma.serviceRequest.create({ data: { organizationId: a.id, name: "Bayo", phone: "08030000000", address: "7 Survey Lane", stage: "SURVEY", customerId: ids.other, planId: ids.plan, surveyAt: new Date() } });
    const d = await portalData(a.id, ids.other);
    expect(d.installs).toEqual([expect.objectContaining({ stage: "SURVEY", plan: "Net Plus", address: "7 Survey Lane" })]);
  });
});
