import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as code } from "@/app/api/my/[orgId]/code/route";
import { POST as logout } from "@/app/api/my/[orgId]/logout/route";
import { POST as pay } from "@/app/api/my/[orgId]/pay/route";
import { PATCH as preferences } from "@/app/api/my/[orgId]/preferences/route";
import { POST as verify } from "@/app/api/my/[orgId]/verify/route";
import { GET as getWa, PUT as putWa } from "@/app/api/billing/whatsapp/settings/route";
import { POST as preview } from "@/app/api/billing/customers/[id]/preview/route";
import { sendPendingNotices } from "@/lib/billing/notices";
import { CUSTOMER_COOKIE, customerSession } from "@/lib/billing/portal";
import { portalData } from "@/lib/billing/portal-data";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs, signOut } from "./helpers";

/** P9 B5: WhatsApp messages and the customer page (docs/p9-billing.md §17). Meta's API is intercepted. */
type Sent = { url: string; body: { to: string; template: { name: string; components: Array<{ type: string; parameters: Array<{ text: string }> }> } } };
const sent: Sent[] = [];
const realFetch = globalThis.fetch;
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const jar = () => (globalThis as unknown as { __cookieJar: Map<string, string> }).__cookieJar;
const lastCode = () => sent.filter((s) => s.body.template.name === "fo_code").at(-1)!.body.template.components[0].parameters[0].text;
const ask = async (org: string, accountRef: string) => readJson<{ message: string }>(await code(request("/x", { method: "POST", body: { accountRef } }), params({ orgId: org })));
const enter = (org: string, accountRef: string, c: string) => verify(request("/x", { method: "POST", body: { accountRef, code: c } }), params({ orgId: org }));

beforeAll(async () => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://graph.facebook.com/")) { sent.push({ url, body: JSON.parse(String(init?.body)) }); return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 }); }
    return realFetch(input, init);
  });
  a = await createOrg("Billing B5");
  b = await createOrg("Billing B5 other");
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TN-${a.tag}`, name: "Ada Obi", phone: "0803 123 4567", whatsappOptIn: true } });
  const bayo = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `TN-B-${a.tag}`, name: "Bayo", phone: "08051234567" } });
  const s = await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `b5-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(Date.now() + 3 * 86_400_000) } });
  const s2 = await prisma.subscription.create({ data: { organizationId: a.id, customerId: bayo.id, planId: plan.id, username: `b5b-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(Date.now() + 3 * 86_400_000) } });
  await prisma.ledgerEntry.create({ data: { organizationId: a.id, customerId: ada.id, kind: "PAYMENT", amountKobo: 500_000, description: "Opening payment", reference: `B5-${a.tag}`, method: "CASH" } });
  Object.assign(ids, { ada: ada.id, bayo: bayo.id, sub: s.id, sub2: s2.id });
});
afterAll(() => { vi.unstubAllGlobals(); });

describe("WhatsApp set-up", () => {
  it("administrators save the provider and templates; the token is encrypted and never returned", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await putWa(request("/x", { method: "PUT", body: { provider: "meta" } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    const res = await readJson<{ ready: Record<string, boolean>; meta: { hasToken: boolean }; test: { ok: boolean; text: string } }>(await putWa(request("/x", { method: "PUT", body: {
      provider: "meta", meta: { accessToken: "EAAG-secret-token-123", phoneNumberId: "1098765432" },
      templates: { reminder: "fo_reminder", suspended: "fo_suspended", receipt: "fo_receipt", code: "fo_code" }, testTo: "08031234567" } })));
    expect(res.body.ready).toEqual({ reminder: true, suspended: true, receipt: true, code: true, ticket: false, outage: false, restored: false });
    expect(res.body.test).toMatchObject({ ok: true, text: "Test receipt sent to +2348031234567." });
    expect(sent.at(-1)!.url).toBe("https://graph.facebook.com/v21.0/1098765432/messages");
    expect(JSON.stringify((await readJson(await getWa())).body)).not.toContain("EAAG-secret-token-123");
    expect(JSON.stringify((await prisma.organization.findUniqueOrThrow({ where: { id: a.id } })).settings)).not.toContain("EAAG-secret-token-123");
  });
});

describe("customer page sign-in", () => {
  it("answers the same whether or not the account exists; sends the code by WhatsApp", async () => {
    signOut(); sent.length = 0;
    const unknown = await ask(a.id, "NO-SUCH-ACCOUNT");
    const known = await ask(a.id, `tn-${a.tag}`); // case does not matter
    expect(known.body.message).toBe(unknown.body.message);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.to).toBe("2348031234567");
    expect(sent[0].body.template.name).toBe("fo_code");
    expect(sent[0].body.template.components.map((c) => c.type)).toEqual(["body", "button"]); // authentication template: copy-code button
    expect(lastCode()).toMatch(/^\d{6}$/);
    expect(JSON.stringify(await prisma.customerLoginCode.findMany({ where: { customerId: ids.ada }, select: { codeHash: true, channel: true } }))).not.toContain(lastCode()); // only the hash is kept
  });

  it("a wrong code fails; the right one signs in to this organization only", async () => {
    const good = lastCode();
    expect((await enter(a.id, `TN-${a.tag}`, good === "000000" ? "111111" : "000000"))!.status).toBe(400);
    expect((await enter(a.id, `TN-${a.tag}`, good))!.status).toBe(200);
    expect(jar().get(CUSTOMER_COOKIE)).toBeTruthy();
    expect(await customerSession(a.id)).toMatchObject({ customerId: ids.ada });
    expect(await customerSession(b.id)).toBeNull();
    expect((await enter(a.id, `TN-${a.tag}`, good))!.status).toBe(400); // used once
    expect((await pay(request("/x", { method: "POST", body: { action: "link" } }), params({ orgId: b.id })))!.status).toBe(401);
  });

  it("allows 5 tries per code and 3 codes per 15 minutes", async () => {
    signOut();
    await ask(a.id, `TN-${a.tag}`); // 2nd code
    const right = lastCode();
    const wrong = right === "123456" ? "654321" : "123456";
    for (let i = 0; i < 5; i++) await enter(a.id, `TN-${a.tag}`, wrong);
    expect((await enter(a.id, `TN-${a.tag}`, right))!.status).toBe(400); // locked after 5 tries
    sent.length = 0;
    await ask(a.id, `TN-${a.tag}`); // 3rd code: sent
    await ask(a.id, `TN-${a.tag}`); // 4th: not sent
    expect(sent).toHaveLength(1);
  });
});

describe("signed in", () => {
  it("shows the customer's own figures, records preferences, and signs out everywhere", async () => {
    signOut();
    await prisma.customerLoginCode.deleteMany({ where: { customerId: ids.ada } });
    await ask(a.id, `TN-${a.tag}`); await enter(a.id, `TN-${a.tag}`, lastCode());
    const d = await portalData(a.id, ids.ada);
    expect(d).toMatchObject({ balanceKobo: 500_000, owedKobo: 1_780_000, customer: { accountRef: `TN-${a.tag}`, phoneMasked: "+234•••••567", whatsappOptIn: true }, org: { canPayOnline: false } });
    expect(d.services).toEqual([expect.objectContaining({ plan: "Net Plus", status: "ACTIVE", monthlyKobo: 2_280_000 })]);
    const p = await readJson<{ error: string }>(await pay(request("/x", { method: "POST", body: { action: "link" } }), params({ orgId: a.id })));
    expect(p).toMatchObject({ status: 409, body: { error: "Online payment is not set up yet." } });
    const pref = await readJson<{ email: string; whatsappOptIn: boolean }>(await preferences(request("/x", { method: "PATCH", body: { email: "ada@example.test", whatsappOptIn: false } }), params({ orgId: a.id })));
    expect(pref.body).toEqual({ email: "ada@example.test", whatsappOptIn: false });
    expect((await prisma.auditEvent.findFirstOrThrow({ where: { organizationId: a.id, action: "CUSTOMER_PREFERENCES" } })).details).toMatchObject({ label: expect.stringMatching(/stopped WhatsApp messages, changed e-mail \(by the customer\)/) });
    const token = jar().get(CUSTOMER_COOKIE)!;
    await logout(request("/x?everywhere=1", { method: "POST" }), params({ orgId: a.id }));
    expect(await customerSession(a.id, token)).toBeNull(); // the old cookie no longer works anywhere
    await prisma.customer.update({ where: { id: ids.ada }, data: { whatsappOptIn: true, email: null } });
  });
});

describe("staff preview", () => {
  it("staff see the page as the customer does, read-only, audited", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = await readJson<{ url: string }>(await preview(request("/x", { method: "POST" }), params({ id: ids.ada })));
    expect(res.body.url).toBe(`/my/${a.id}`);
    expect(await customerSession(a.id)).toMatchObject({ customerId: ids.ada, preview: a.users.NOC_ENGINEER.id });
    expect((await pay(request("/x", { method: "POST", body: { action: "link" } }), params({ orgId: a.id })))!.status).toBe(403);
    expect((await preferences(request("/x", { method: "PATCH", body: { whatsappOptIn: false } }), params({ orgId: a.id })))!.status).toBe(403);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "CUSTOMER_PAGE_PREVIEWED", actorId: a.users.NOC_ENGINEER.id } })).toBe(1);
    await signInAs(b.users.ORG_ADMIN);
    expect((await preview(request("/x", { method: "POST" }), params({ id: ids.ada })))!.status).toBe(404);
  });
});

describe("notices by WhatsApp", () => {
  it("sends to customers who agreed; the others are told why not", async () => {
    sent.length = 0;
    await prisma.billingNotice.createMany({ data: [
      { organizationId: a.id, customerId: ids.ada, subscriptionId: ids.sub, kind: "DUE_5D", dueKey: "k1" },
      { organizationId: a.id, customerId: ids.bayo, subscriptionId: ids.sub2, kind: "DUE_5D", dueKey: "k1" },
    ] });
    await sendPendingNotices(100, null);
    expect(sent).toHaveLength(1);
    expect(sent[0].body.template.name).toBe("fo_reminder");
    expect(sent[0].body.template.components[0].parameters.map((p) => p.text).slice(0, 2)).toEqual(["Ada", "Net Plus"]);
    expect(await prisma.billingNotice.findFirstOrThrow({ where: { customerId: ids.ada } })).toMatchObject({ status: "SENT", channel: "WHATSAPP" });
    expect(await prisma.billingNotice.findFirstOrThrow({ where: { customerId: ids.bayo } })).toMatchObject({ status: "NO_CHANNEL", lastError: "no WhatsApp consent; not on Telegram; no e-mail address" });
  });
});
