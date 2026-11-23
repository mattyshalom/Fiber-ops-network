import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as customerPaystack } from "@/app/api/billing/customers/[id]/paystack/route";
import { GET as wallet } from "@/app/api/billing/customers/[id]/wallet/route";
import { POST as webhook } from "@/app/api/billing/paystack/[orgId]/route";
import { GET as listPayments, POST as assign } from "@/app/api/billing/paystack/payments/route";
import { GET as getSettings, PUT as putSettings } from "@/app/api/billing/paystack/settings/route";
import { sign } from "@/lib/billing/paystack";
import { reconcilePaystack } from "@/lib/billing/paystack-credit";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** P9 B4: Paystack (docs/p9-billing.md §5) against a fake Paystack API. */
const KEY = "sk_test_0123456789abcdefghijABCDEFGHIJ";
const PRICE = 2_280_000;
type Txn = { reference: string; status: string; amount: number; currency: string; channel: string; paid_at: string; customer: { email: string; customer_code: string | null }; metadata: unknown };
const txns = new Map<string, Txn>();
let server: Server;
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (code: number, body: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { status: false, message: "Invalid key" });
    const url = new URL(req.url!, "http://x");
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      const json = body ? JSON.parse(body) : {};
      if (req.method === "GET" && url.pathname === "/transaction") return send(200, { status: true, data: [...txns.values()].filter((t) => t.status === "success"), meta: { pageCount: 1 } });
      if (req.method === "GET" && url.pathname.startsWith("/transaction/verify/")) {
        const t = txns.get(decodeURIComponent(url.pathname.split("/").pop()!));
        return t ? send(200, { status: true, data: t }) : send(404, { status: false, message: "Transaction reference not found" });
      }
      if (req.method === "POST" && url.pathname === "/transaction/initialize") return send(200, { status: true, data: { authorization_url: `https://checkout.paystack.test/${json.reference}`, access_code: "ac", reference: json.reference } });
      if (req.method === "POST" && url.pathname === "/customer") return send(200, { status: true, data: { customer_code: `CUS_${json.email.split("@")[0]}` } });
      if (req.method === "POST" && url.pathname === "/dedicated_account") return send(200, { status: true, data: { account_number: "9930000042", account_name: "THINKNET/ADA OBI", bank: { name: "Test Bank" } } });
      send(404, { status: false, message: "Not found" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  process.env.PAYSTACK_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  a = await createOrg("Billing B4");
  b = await createOrg("Billing B4 other");
  await prisma.organization.update({ where: { id: a.id }, data: { settings: { billing: { mode: "LIVE" } } } });
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: PRICE } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `B4-${a.tag}`, name: "Ada Obi", email: `ada${a.tag}@example.test`, phone: "08030000000" } });
  const sub = await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plan.id, username: `b4-${a.tag}`, ntHash: "0".repeat(32), status: "SUSPENDED", paidUntil: new Date(Date.now() - 10 * 86_400_000) } });
  Object.assign(ids, { ada: ada.id, sub: sub.id });
});
afterAll(async () => { delete process.env.PAYSTACK_BASE_URL; await new Promise((r) => server?.close(r)); });

const hook = (org: string, event: unknown, key = KEY) => {
  const raw = JSON.stringify(event);
  return webhook(new Request("http://x/hook", { method: "POST", headers: { "Content-Type": "application/json", "x-paystack-signature": sign(raw, key) }, body: raw }), params({ orgId: org }));
};
const paid = (reference: string, amount: number, over: Partial<Txn> = {}): Txn => ({ reference, status: "success", amount, currency: "NGN", channel: "card", paid_at: new Date().toISOString(), customer: { email: "payer@example.test", customer_code: null }, metadata: {}, ...over });
const balance = async () => (await readJson<{ balanceKobo: number }>(await wallet(request("/x"), params({ id: ids.ada })))).body.balanceKobo;

describe("setting up Paystack", () => {
  it("administrators set the key; it is checked with Paystack, stored encrypted and never returned", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await putSettings(request("/x", { method: "PUT", body: { secretKey: KEY } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await putSettings(request("/x", { method: "PUT", body: { secretKey: "pk_test_nope" } })))!.status).toBe(400);
    const refused = await readJson<{ error: string }>(await putSettings(request("/x", { method: "PUT", body: { secretKey: "sk_test_wrongwrongwrongwrongwrong" } })));
    expect(refused.body.error).toMatch(/Paystack refused the key/);
    const ok = await readJson<Record<string, unknown>>(await putSettings(request("/x", { method: "PUT", body: { secretKey: KEY, dvaBank: "test-bank" } })));
    expect(ok.body).toMatchObject({ configured: true, mode: "TEST", keyHint: "sk_test_…GHIJ", dvaBank: "test-bank", webhookPath: `/api/billing/paystack/${a.id}` });
    expect(JSON.stringify((await readJson(await getSettings())).body)).not.toContain(KEY);
    expect(JSON.stringify((await prisma.organization.findUniqueOrThrow({ where: { id: a.id } })).settings)).not.toContain(KEY);
  });
});

describe("customers pay", () => {
  it("gives a customer a dedicated bank account and a payment link for what they owe", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const account = await readJson<{ accountNumber: string; bankName: string }>(await customerPaystack(request("/x", { method: "POST", body: { action: "account" } }), params({ id: ids.ada })));
    expect(account.body).toMatchObject({ accountNumber: "9930000042", bankName: "Test Bank" });
    const link = await readJson<{ url: string; reference: string; amountKobo: number }>(await customerPaystack(request("/x", { method: "POST", body: { action: "link" } }), params({ id: ids.ada })));
    expect(link.body.amountKobo).toBe(PRICE);
    expect(link.body.url).toBe(`https://checkout.paystack.test/${link.body.reference}`);
    ids.ref = link.body.reference;
  });

  it("refuses unsigned webhooks; a signed one is confirmed with Paystack, credited once and reconnects", async () => {
    expect((await hook(a.id, { event: "charge.success", data: { reference: ids.ref } }, "sk_test_someone_elses_key_xxxxxxxxxx"))!.status).toBe(401);
    txns.set(ids.ref, paid(ids.ref, PRICE, { metadata: { customerId: ids.ada } }));
    // The webhook body claims more; Paystack's verify answer decides the amount.
    const res = await readJson<{ status: string }>(await hook(a.id, { event: "charge.success", data: { reference: ids.ref, amount: 99_999_999 } }));
    expect(res.body.status).toBe("CREDITED");
    expect(await balance()).toBe(0); // credited ₦22,800, renewed ₦22,800
    const s = await prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
    expect(s.status).toBe("ACTIVE");
    expect(s.paidUntil!.getTime()).toBeGreaterThan(Date.now() + 27 * 86_400_000);
    expect(await prisma.radiusAction.count({ where: { subscriptionId: ids.sub, kind: "DISCONNECT" } })).toBe(1); // reconnect
    expect((await readJson<{ status: string }>(await hook(a.id, { event: "charge.success", data: { reference: ids.ref } }))).body.status).toBe("ALREADY");
    expect(await prisma.ledgerEntry.count({ where: { customerId: ids.ada, kind: "PAYMENT" } })).toBe(1);
  });

  it("a failed payment is not credited", async () => {
    txns.set("REF-FAILED", paid("REF-FAILED", PRICE, { status: "failed", metadata: { customerId: ids.ada } }));
    expect((await readJson<{ status: string }>(await hook(a.id, { event: "charge.success", data: { reference: "REF-FAILED" } }))).body.status).toBe("FAILED");
    expect(await prisma.ledgerEntry.count({ where: { customerId: ids.ada, kind: "PAYMENT" } })).toBe(1);
  });

  it("a bank transfer to the dedicated account is credited to its customer", async () => {
    txns.set("DVA-1", paid("DVA-1", 500_000, { channel: "dedicated_nuban", customer: { email: `ada${a.tag}@example.test`, customer_code: `CUS_ada${a.tag}` } }));
    expect((await readJson<{ status: string }>(await hook(a.id, { event: "charge.success", data: { reference: "DVA-1" } }))).body.status).toBe("CREDITED");
    expect(await balance()).toBe(500_000);
  });

  it("an unknown payer is kept for staff, who assign it once", async () => {
    txns.set("WHO-1", paid("WHO-1", 300_000, { customer: { email: "stranger@example.test", customer_code: "CUS_unknown" } }));
    expect((await readJson<{ status: string }>(await hook(a.id, { event: "charge.success", data: { reference: "WHO-1" } }))).body.status).toBe("UNMATCHED");
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const list = await readJson<{ unmatched: number; payments: Array<{ reference: string; status: string }> }>(await listPayments(request("/api/billing/paystack/payments?status=UNMATCHED")));
    expect(list.body.unmatched).toBe(1);
    expect((await assign(request("/x", { method: "POST", body: { reference: "WHO-1", customerId: ids.ada } })))!.status).toBe(200);
    expect(await balance()).toBe(800_000);
    expect((await assign(request("/x", { method: "POST", body: { reference: "WHO-1", customerId: ids.ada } })))!.status).toBe(409);
  });

  it("reconciliation credits a payment whose webhook never came", async () => {
    txns.set("MISSED-1", paid("MISSED-1", 200_000, { metadata: { customerId: ids.ada } }));
    const results = await reconcilePaystack();
    expect(results.find((r) => r.organizationId === a.id)).toMatchObject({ credited: 1 });
    expect(await balance()).toBe(1_000_000);
    expect((await reconcilePaystack()).find((r) => r.organizationId === a.id)).toMatchObject({ credited: 0 }); // nothing twice
  });

  it("another organization's webhook address does not accept this organization's payments", async () => {
    expect((await hook(b.id, { event: "charge.success", data: { reference: ids.ref } }))!.status).toBe(404); // no Paystack set up there
    await signInAs(b.users.ORG_ADMIN);
    expect((await customerPaystack(request("/x", { method: "POST", body: { action: "link" } }), params({ id: ids.ada })))!.status).toBe(404);
  });
});
