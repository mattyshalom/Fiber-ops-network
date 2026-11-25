import { beforeAll, describe, expect, it } from "vitest";
import { GET as desk } from "@/app/api/billing/accounts/route";
import { POST as close } from "@/app/api/billing/accounts/close/route";
import { GET as exportCsv } from "@/app/api/billing/accounts/export/route";
import { POST as adjust } from "@/app/api/billing/customers/[id]/adjustments/route";
import { accountsDay, debtors } from "@/lib/billing/accounts";
import { prisma } from "@/lib/prisma";
import { createOrg, request, signInAs } from "./helpers";

/** Accounts desk (docs/p11-modules.md §18, slice M4d). Lagos is UTC+1. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const NOW = new Date("2026-11-25T15:00:00Z"); // 16:00 in Lagos
const DAY = "2026-11-25";

beforeAll(async () => {
  a = await createOrg("Accounts desk");
  const plan = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Starter", downloadKbps: 15000, uploadKbps: 15000, priceKobo: 1_375_000 } });
  ids.ada = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `AD-${a.tag}`, name: "Ada Obi" } })).id;
  ids.bayo = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `BA-${a.tag}`, name: "Bayo Ade", phone: "0803" } })).id;
  ids.chi = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `CH-${a.tag}`, name: "Chi Eze" } })).id;
  let ref = 0;
  const pay = (customerId: string, kobo: number, method: string, at: string) => ({ organizationId: a.id, customerId, kind: "PAYMENT" as const, amountKobo: kobo, method, description: "Payment", reference: `R${ref++}-${a.tag}`, createdAt: new Date(at), actorId: a.users.ACCOUNTS.id });
  await prisma.ledgerEntry.createMany({ data: [
    pay(ids.ada, 1_000_000, "CASH", "2026-11-24T23:30:00Z"), // 00:30 on the 25th, Lagos
    pay(ids.ada, 500_000, "TRANSFER", "2026-11-25T10:00:00Z"),
    pay(ids.chi, 250_000, "CASH", "2026-11-24T22:30:00Z"), // 23:30 on the 24th: not today
  ] });
  // Bayo: suspended 75 days, owes one month; Chi: in grace 10 days, wallet covers part.
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ids.bayo, planId: plan.id, username: `ba-${a.tag}`, ntHash: "0".repeat(32), status: "SUSPENDED", paidUntil: new Date(NOW.getTime() - 75 * 86_400_000) } });
  await prisma.subscription.create({ data: { organizationId: a.id, customerId: ids.chi, planId: plan.id, username: `ch-${a.tag}`, ntHash: "0".repeat(32), status: "GRACE", paidUntil: new Date(NOW.getTime() - 10 * 86_400_000) } });
});

describe("accounts desk", () => {
  it("adds up the local day by method, with each payment and who recorded it", async () => {
    const d = await accountsDay(a.id, DAY, NOW);
    expect(d).toMatchObject({ day: DAY, isToday: true });
    expect(d.takings.totals).toEqual({ CASH: { count: 1, kobo: 1_000_000 }, TRANSFER: { count: 1, kobo: 500_000 } });
    expect(d.takings.totalKobo).toBe(1_500_000);
    expect(d.takings.payments.map((p) => p.by)).toEqual([a.users.ACCOUNTS.name, a.users.ACCOUNTS.name]);
    expect((await accountsDay(a.id, "2026-11-24", NOW)).takings.totalKobo).toBe(250_000);
  });

  it("debtors by age: what they owe after their wallet", async () => {
    const r = await debtors(a.id, NOW);
    expect(r.customers.map((c) => [c.name, c.bucket, c.owedKobo])).toEqual([["Bayo Ade", "61-90", 1_375_000], ["Chi Eze", "0-30", 1_125_000]]);
    expect(r.buckets["61-90"]).toEqual({ count: 1, kobo: 1_375_000 });
    expect(r.totalKobo).toBe(2_500_000);
  });

  it("closes a day, and flags it when its payments change afterwards", async () => {
    await signInAs(a.users.ACCOUNTS);
    expect((await close(request("/x", { body: { day: "2026-11-24", note: "Cash banked" } })))!.status).toBe(200);
    expect((await close(request("/x", { body: { day: "2999-01-01" } })))!.status).toBe(400);
    expect((await accountsDay(a.id, "2026-11-24", NOW)).close).toMatchObject({ totalKobo: 250_000, note: "Cash banked", changedSince: false, by: a.users.ACCOUNTS.name });
    await prisma.ledgerEntry.create({ data: { organizationId: a.id, customerId: ids.chi, kind: "PAYMENT", amountKobo: 100_000, method: "POS", description: "Late entry", reference: `LATE-${a.tag}`, createdAt: new Date("2026-11-24T12:00:00Z") } });
    expect((await accountsDay(a.id, "2026-11-24", NOW)).close?.changedSince).toBe(true);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "BILLING_DAY_CLOSED" } })).toBe(1);
  });

  it("records a refund as money leaving the wallet", async () => {
    await signInAs(a.users.ACCOUNTS);
    expect((await adjust(request("/x", { body: { amountKobo: -200_000, reason: "Double payment returned", kind: "REFUND" } }), { params: Promise.resolve({ id: ids.ada }) }))!.status).toBe(201);
    const today = await accountsDay(a.id, null);
    expect(today.refunds.map((r) => r.kobo)).toContain(-200_000);
  });

  it("exports the ledger as CSV for the accounting package", async () => {
    await signInAs(a.users.ACCOUNTS);
    const res = (await exportCsv(request(`/api/billing/accounts/export?from=2026-11-24&to=${DAY}`)))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toContain(`ledger-2026-11-24-to-${DAY}.csv`);
    const csv = await res.text();
    expect(csv).toContain("Entry,Date and time,Account,Customer,Type,Method,Reference,Amount (NGN),Description");
    expect(csv).toContain(`AD-${a.tag},Ada Obi,PAYMENT,CASH`);
    expect(csv).toContain("2026-11-25T00:30:00"); // local time
    expect((await exportCsv(request("/api/billing/accounts/export?from=2026-11-25&to=2026-11-01")))!.status).toBe(400);
  });

  it("is for Accounts and administrators only", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await desk(request("/api/billing/accounts")))!.status).toBe(403);
    expect((await close(request("/x", { body: { day: DAY } })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await desk(request("/api/billing/accounts")))!.status).toBe(200);
  });
});
