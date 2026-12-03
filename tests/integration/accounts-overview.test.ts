import { beforeAll, describe, expect, it } from "vitest";
import { GET as overview } from "@/app/api/billing/accounts/overview/route";
import { accountsOverview } from "@/lib/billing/overview";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Accounts overview (2026-12-03): a month's money against the last, checks, customers, operations. Lagos is UTC+1. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const NOW = new Date("2026-11-20T12:00:00Z");

beforeAll(async () => {
  a = await createOrg("Accounts overview");
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Home 20", downloadKbps: 20000, uploadKbps: 20000, priceKobo: 1_075_000, vatPercent: 7.5 } });
  for (const [k, name] of [["ada", "Ada Obi"], ["bayo", "Bayo Ade"], ["chi", "Chi Eze"]] as const) ids[k] = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `${k.toUpperCase()}-${a.tag}`, name } })).id;
  let ref = 0;
  const entry = (customerId: string, kind: "PAYMENT" | "RENEWAL" | "FEE" | "REFUND" | "ADJUSTMENT", kobo: number, at: string, extra: object = {}) =>
    ({ organizationId: a.id, customerId, kind, amountKobo: kobo, description: kind.toLowerCase(), reference: `OV${ref++}-${a.tag}`, createdAt: new Date(at), ...extra });
  await prisma.ledgerEntry.createMany({ data: [
    // October: received 1,000,000, billed 1,075,000.
    entry(ids.ada, "PAYMENT", 1_000_000, "2026-10-10T10:00:00Z", { method: "CASH" }),
    entry(ids.ada, "RENEWAL", -1_075_000, "2026-10-10T10:01:00Z", { vatPercent: 7.5 }),
    // November: received 2,150,000 (cash + Paystack), billed 2 renewals + a fee, a refund and an adjustment.
    entry(ids.ada, "PAYMENT", 1_075_000, "2026-11-02T09:00:00Z", { method: "CASH", actorId: a.users.ACCOUNTS.id }),
    entry(ids.bayo, "PAYMENT", 1_075_000, "2026-11-05T09:00:00Z", { method: "PAYSTACK" }),
    entry(ids.ada, "RENEWAL", -1_075_000, "2026-11-02T09:01:00Z", { vatPercent: 7.5 }),
    entry(ids.bayo, "RENEWAL", -1_075_000, "2026-11-05T09:01:00Z", { vatPercent: 7.5 }),
    entry(ids.chi, "FEE", -2_000_000, "2026-11-06T09:00:00Z"),
    entry(ids.bayo, "REFUND", -100_000, "2026-11-07T09:00:00Z", { actorId: a.users.ACCOUNTS.id }),
    entry(ids.chi, "ADJUSTMENT", 50_000, "2026-11-08T09:00:00Z", { actorId: a.users.ORG_ADMIN.id }),
  ] });
  // 2 Nov closed correctly; 5 Nov not closed.
  await prisma.billingDayClose.create({ data: { organizationId: a.id, day: "2026-11-02", totals: { CASH: { count: 1, kobo: 1_075_000 } }, totalKobo: 1_075_000, closedById: a.users.ACCOUNTS.id } });
  const sub = (customerId: string, status: "ACTIVE" | "GRACE" | "SUSPENDED", paidUntil: Date, termMonths = 1) =>
    prisma.subscription.create({ data: { organizationId: a.id, customerId, planId: plan.id, username: `u-${customerId.slice(0, 8)}`, ntHash: "0".repeat(32), status, paidUntil, termMonths } });
  await sub(ids.ada, "ACTIVE", new Date(NOW.getTime() + 3 * 86_400_000)); // renews within 7 days
  await sub(ids.bayo, "GRACE", new Date(NOW.getTime() - 2 * 86_400_000));
  await sub(ids.chi, "SUSPENDED", new Date(NOW.getTime() - 40 * 86_400_000));
});

describe("accounts overview", () => {
  it("the month's money against last month, VAT, net cash and wallets", async () => {
    const o = await accountsOverview(a.id, 2026, 11, NOW);
    expect(o.month).toBe("2026-11");
    expect(o.money).toMatchObject({
      receivedKobo: 2_150_000, payments: 2, renewalsKobo: 2_150_000, feesKobo: 2_000_000, billedKobo: 4_150_000,
      refundsKobo: 100_000, adjustmentsKobo: 50_000, vatKobo: 150_000, purchasesKobo: 0, netCashKobo: 2_050_000,
      previous: { receivedKobo: 1_000_000, billedKobo: 1_075_000 },
    });
    expect(o.money.change.received).toBeCloseTo(1.15);
    expect(o.money.collectionRate).toBeCloseTo(2_150_000 / 4_150_000);
    expect(o.money.byMethod.map((m) => [m.method, m.kobo])).toEqual([["CASH", 1_075_000], ["PAYSTACK", 1_075_000]].sort((x, y) => (y[1] as number) - (x[1] as number)));
    // Two live services (Ada active, Bayo in grace) at ₦10,750 a month.
    expect(o.money.mrrKobo).toBe(2_150_000);
    expect(o.trend).toHaveLength(12);
    expect(o.trend.slice(-2)).toEqual([{ month: "2026-10", billedKobo: 1_075_000, receivedKobo: 1_000_000 }, { month: "2026-11", billedKobo: 4_150_000, receivedKobo: 2_150_000 }]);
  });

  it("checks, customers and operations", async () => {
    const o = await accountsOverview(a.id, 2026, 11, NOW);
    expect(o.controls).toMatchObject({ notClosed: ["2026-11-05"], changed: [], daysClosed: 1, paystackUnmatched: 0 });
    expect(o.controls.manual.map((e) => [e.kind, e.by])).toEqual([["ADJUSTMENT", a.users.ORG_ADMIN.name], ["REFUND", a.users.ACCOUNTS.name]]);
    expect(o.customers).toMatchObject({ live: 2, active: 1, grace: 1, suspended: 1, dueNext7: { count: 1, kobo: 1_075_000 } });
    expect(o.operations.jobsOpen).toBe(0);
  });

  it("Accounts and administrators only", async () => {
    await signInAs(a.users.ACCOUNTS);
    const r = await readJson<{ month: string }>((await overview(request("/api/billing/accounts/overview?month=2026-11")))!);
    expect(r.status).toBe(200);
    expect(r.body.month).toBe("2026-11");
    expect((await overview(request("/api/billing/accounts/overview?month=26-11")))!.status).toBe(400);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await overview(request("/api/billing/accounts/overview")))!.status).toBe(403);
  });
});
