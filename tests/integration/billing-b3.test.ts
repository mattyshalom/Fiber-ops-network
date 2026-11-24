import { beforeAll, describe, expect, it } from "vitest";
import { POST as adjust } from "@/app/api/billing/customers/[id]/adjustments/route";
import { POST as pay } from "@/app/api/billing/customers/[id]/payments/route";
import { GET as wallet } from "@/app/api/billing/customers/[id]/wallet/route";
import { POST as runNow } from "@/app/api/billing/runs/route";
import { PUT as putSettings } from "@/app/api/billing/settings/route";
import { addMonths } from "@/lib/billing/cycle";
import { sendPendingNotices } from "@/lib/billing/notices";
import { runBilling } from "@/lib/billing/run";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** P9 B3: wallet, renewals, grace, suspension with its safeguards, notices (docs/p9-billing.md §4, §6). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const H = 3_600_000; const D = 24 * H;
const PRICE = 2_280_000; // Net Plus, ₦22,800 including VAT
const sub = () => prisma.subscription.findUniqueOrThrow({ where: { id: ids.sub } });
const body = (b: unknown) => request("/x", { method: "POST", body: b });
// Noon and 22:00 in Lagos (UTC+1) on a fixed weekday, for suspension-hours checks.
const lagos = (iso: string) => new Date(iso);

beforeAll(async () => {
  a = await createOrg("Billing B3");
  b = await createOrg("Billing B3 other");
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: PRICE } });
  const customer = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `B3-${a.tag}`, name: "Ada Obi", email: "ada@example.test" } });
  const s = await prisma.subscription.create({ data: { organizationId: a.id, customerId: customer.id, planId: plan.id, username: `b3-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(Date.now() - H) } });
  Object.assign(ids, { plan: plan.id, customer: customer.id, sub: s.id });
});

describe("dry run first", () => {
  it("starts in dry run: a run reports what it would do and changes nothing", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const run = await readJson<{ mode: string; items: Array<{ step: string; applied: boolean }> }>(await runNow());
    expect(run.body.mode).toBe("DRY_RUN");
    expect(run.body.items).toEqual([expect.objectContaining({ step: "GRACE", applied: false })]);
    expect((await sub()).status).toBe("ACTIVE");
    expect(await prisma.billingNotice.count({ where: { subscriptionId: ids.sub } })).toBe(0);
  });

  it("going live must be confirmed, by an administrator", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await putSettings(request("/x", { method: "PUT", body: { mode: "LIVE", confirm: "LIVE" } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await putSettings(request("/x", { method: "PUT", body: { mode: "LIVE" } })))!.status).toBe(400);
    const res = await readJson<{ mode: string; graceDays: number; suspendFrom: string }>(await putSettings(request("/x", { method: "PUT", body: { mode: "LIVE", confirm: "LIVE" } })));
    expect(res.body).toMatchObject({ mode: "LIVE", graceDays: 2, suspendFrom: "09:00" });
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "BILLING_MODE_CHANGED" } })).toBe(1);
  });
});

describe("live cycle", () => {
  it("unpaid → grace, with a notice", async () => {
    await signInAs(a.users.ORG_ADMIN);
    await runNow();
    expect((await sub()).status).toBe("GRACE");
    expect(await prisma.billingNotice.findMany({ where: { subscriptionId: ids.sub }, select: { kind: true } })).toEqual([{ kind: "GRACE" }]);
  });

  it("a payment renews at once from the paid-up date (no gap), once per reference", async () => {
    const before = (await sub()).paidUntil!;
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const paid = await readJson<{ balanceKobo: number; run: { items: Array<{ step: string }> } }>(await pay(body({ amountKobo: PRICE, method: "TRANSFER", reference: `TRF-${a.tag}` }), params({ id: ids.customer })));
    expect(paid.status).toBe(201);
    expect(paid.body.balanceKobo).toBe(0);
    expect(paid.body.run.items.map((i) => i.step)).toEqual(["RENEW"]);
    const s = await sub();
    expect(s.status).toBe("ACTIVE");
    expect(s.paidUntil!.toISOString()).toBe(addMonths(before, 1, "Africa/Lagos").toISOString());
    const again = await readJson<{ duplicate: boolean; balanceKobo: number }>(await pay(body({ amountKobo: PRICE, method: "TRANSFER", reference: `TRF-${a.tag}` }), params({ id: ids.customer })));
    expect(again.body).toMatchObject({ duplicate: true, balanceKobo: 0 });
    expect((await pay(body({ amountKobo: 999, method: "CASH", reference: `TRF-${a.tag}` }), params({ id: ids.customer })))!.status).toBe(409);
    expect((await pay(body({ amountKobo: 15_000_000, method: "CASH" }), params({ id: ids.customer })))!.status).toBe(403); // above ₦100,000: administrators
    const w = await readJson<{ entries: Array<{ kind: string; amountKobo: number }>; notices: Array<{ kind: string }> }>(await wallet(request("/x"), params({ id: ids.customer })));
    expect(w.body.entries.map((e) => `${e.kind}:${e.amountKobo}`)).toEqual([`RENEWAL:-${PRICE}`, `PAYMENT:${PRICE}`]);
    expect(w.body.notices.map((n) => n.kind).sort()).toEqual(["GRACE", "RENEWED", "RESTORED"]);
  });

  it("suspends after the grace days only within suspension hours; a payment reconnects from now", async () => {
    await prisma.subscription.update({ where: { id: ids.sub }, data: { status: "ACTIVE", paidUntil: lagos("2026-11-20T10:00:00Z") } });
    const night = await runBilling(a.id, { trigger: "MANUAL", now: lagos("2026-11-24T21:00:00Z") }); // 22:00 Lagos
    expect(night.items.map((i) => i.step)).toEqual(["WAIT", "GRACE"]);
    expect((await sub()).status).toBe("GRACE");
    const noon = await runBilling(a.id, { trigger: "MANUAL", now: lagos("2026-11-25T11:00:00Z") });
    expect(noon.items.map((i) => i.step)).toEqual(["SUSPEND"]);
    expect((await sub()).status).toBe("SUSPENDED");
    expect(await prisma.radiusAction.count({ where: { subscriptionId: ids.sub, kind: "DISCONNECT" } })).toBe(1); // the router is told
    await signInAs(a.users.ORG_ADMIN);
    const credit = await readJson<{ run: { items: Array<{ step: string; detail: string }> } }>(await adjust(body({ amountKobo: PRICE, reason: "Goodwill for the outage" }), params({ id: ids.customer })));
    expect(credit.body.run.items[0].step).toBe("RENEW");
    const s = await sub();
    expect(s.status).toBe("ACTIVE");
    expect(s.paidUntil!.getTime()).toBeGreaterThan(Date.now() + 27 * D); // a month from now, not from 20 November
  });

  it("never-suspend services stay on", async () => {
    await prisma.subscription.update({ where: { id: ids.sub }, data: { status: "GRACE", paidUntil: lagos("2026-11-20T10:00:00Z"), neverSuspend: true } });
    expect((await runBilling(a.id, { trigger: "MANUAL", now: lagos("2026-11-25T11:00:00Z") })).items).toEqual([]);
    expect((await sub()).status).toBe("GRACE");
    await prisma.subscription.update({ where: { id: ids.sub }, data: { neverSuspend: false } });
  });
});

describe("circuit breaker", () => {
  it("a run that would suspend too many suspends nobody and is flagged", async () => {
    const plan = await prisma.billingPlan.create({ data: { organizationId: b.id, name: "Net Starter", downloadKbps: 15000, uploadKbps: 15000, priceKobo: 1_375_000 } });
    await prisma.organization.update({ where: { id: b.id }, data: { settings: { billing: { mode: "LIVE" } } } });
    for (let i = 0; i < 12; i++) {
      const c = await prisma.customer.create({ data: { organizationId: b.id, accountRef: `CB-${i}-${b.tag}`, name: `Customer ${i}` } });
      await prisma.subscription.create({ data: { organizationId: b.id, customerId: c.id, planId: plan.id, username: `cb-${i}-${b.tag}`, ntHash: "0".repeat(32), status: "GRACE", paidUntil: lagos("2026-11-20T10:00:00Z") } });
    }
    const run = await runBilling(b.id, { trigger: "SCHEDULE", now: lagos("2026-11-25T11:00:00Z") });
    expect(run.tripped).toBe(true);
    expect(run.summary).toMatchObject({ SUSPEND: 0, BLOCKED: 12, suspensionsPlanned: 12 });
    expect(await prisma.subscription.count({ where: { organizationId: b.id, status: "SUSPENDED" } })).toBe(0);
    expect(await prisma.auditEvent.count({ where: { organizationId: b.id, action: "BILLING_BREAKER_TRIPPED" } })).toBe(1);
  });
});

describe("notices", () => {
  it("e-mails customers with an address; the others are marked as not reachable", async () => {
    const other = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `B3-NOMAIL-${a.tag}`, name: "Bayo" } });
    const s = await prisma.subscription.create({ data: { organizationId: a.id, customerId: other.id, planId: ids.plan, username: `b3-nomail-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", paidUntil: new Date(Date.now() - H) } });
    await runBilling(a.id, { trigger: "MANUAL" });
    const sent: Array<{ to: string; subject: string; text: string }> = [];
    await sendPendingNotices(100, { host: "smtp.test", port: 587, secure: false, user: null, password: null, from: "billing@isp.test" }, async (_c, m) => { sent.push(m); return {} as never; }, undefined, null, a.id); // only this organization's notices
    expect(sent.length).toBeGreaterThanOrEqual(1);
    expect(sent.every((m) => m.to === "ada@example.test")).toBe(true);
    expect(sent.find((m) => m.subject.startsWith("Receipt"))?.text).toMatch(/₦22,800 was taken from your wallet for Net Plus/);
    expect((await prisma.billingNotice.findFirstOrThrow({ where: { subscriptionId: s.id } })).status).toBe("NO_CHANNEL");
  });

  it("keeps wallets private to their organization", async () => {
    await signInAs(b.users.ORG_ADMIN);
    expect((await wallet(request("/x"), params({ id: ids.customer })))!.status).toBe(404);
    expect((await pay(body({ amountKobo: 100_000, method: "CASH" }), params({ id: ids.customer })))!.status).toBe(404);
  });
});
