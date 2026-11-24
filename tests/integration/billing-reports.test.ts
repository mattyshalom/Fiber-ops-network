import { beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/api/billing/reports/route";
import { sendDueDigests } from "@/lib/billing/digest";
import { monthlyReport, type MonthlyReport } from "@/lib/billing/reports";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Monthly revenue and collections report (docs/p9-billing.md §22). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
// Lagos is UTC+1: 2026-10-31 23:30 UTC is already 1 November locally.
const L = (iso: string) => new Date(iso);

beforeAll(async () => {
  a = await createOrg("Reports");
  const starter = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Starter", downloadKbps: 15000, uploadKbps: 15000, priceKobo: 1_375_000 } });
  const plus = await prisma.billingPlan.create({ data: { organizationId: a.id, name: "Net Plus", downloadKbps: 25000, uploadKbps: 25000, priceKobo: 2_280_000 } });
  const nas = await prisma.radiusNas.create({ data: { organizationId: a.id, name: "Alagbole-core", ipAddress: `10.99.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, secret: "s".repeat(20) } });
  const ada = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `RA-${a.tag}`, name: "Ada Obi" } });
  const bayo = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `RB-${a.tag}`, name: "Bayo Ade" } });
  const s1 = await prisma.subscription.create({ data: { organizationId: a.id, customerId: ada.id, planId: plus.id, nasId: nas.id, username: `ra-${a.tag}`, ntHash: "0".repeat(32), status: "ACTIVE", createdAt: L("2026-11-03T10:00:00Z") } });
  const s2 = await prisma.subscription.create({ data: { organizationId: a.id, customerId: bayo.id, planId: starter.id, username: `rb-${a.tag}`, ntHash: "0".repeat(32), status: "SUSPENDED", statusChangedAt: L("2026-11-10T10:00:00Z"), createdAt: L("2026-09-01T10:00:00Z") } });
  ids.ada = ada.id;
  let ref = 0;
  const entry = (customerId: string, kind: "PAYMENT" | "RENEWAL" | "ADJUSTMENT", amountKobo: number, at: string, extra: Record<string, unknown> = {}) =>
    ({ organizationId: a.id, customerId, kind, amountKobo, description: kind, reference: `R${ref++}-${a.tag}`, createdAt: L(at), ...extra });
  await prisma.ledgerEntry.createMany({ data: [
    entry(ada.id, "PAYMENT", 2_280_000, "2026-10-31T23:30:00Z", { method: "PAYSTACK" }), // 1 Nov, Lagos
    entry(ada.id, "RENEWAL", -2_280_000, "2026-11-01T08:00:00Z", { subscriptionId: s1.id }),
    entry(bayo.id, "PAYMENT", 500_000, "2026-11-15T10:00:00Z", { method: "CASH" }),
    entry(bayo.id, "RENEWAL", -1_375_000, "2026-11-02T10:00:00Z", { subscriptionId: s2.id }),
    entry(bayo.id, "PAYMENT", 1_000_000, "2026-10-05T10:00:00Z", { method: "CASH" }),
    entry(bayo.id, "RENEWAL", -1_375_000, "2026-10-02T10:00:00Z", { subscriptionId: s2.id }),
    entry(ada.id, "PAYMENT", 999_999, "2026-11-30T23:30:00Z", { method: "CASH" }), // 1 Dec, Lagos: not November
  ] });
  await prisma.subscriptionEvent.createMany({ data: [
    { organizationId: a.id, subscriptionId: s2.id, kind: "STATUS", fromStatus: "GRACE", toStatus: "SUSPENDED", at: L("2026-11-10T10:00:00Z") },
  ] });
});

describe("monthly report", () => {
  let r: MonthlyReport;
  it("adds up the month in Lagos time", async () => {
    r = await monthlyReport(a.id, 2026, 11, L("2026-11-24T12:00:00Z"));
    expect(r.month).toBe("2026-11");
    expect(r.billed).toEqual({ kobo: 3_655_000, count: 2 });
    expect(r.received.kobo).toBe(2_780_000);
    expect(r.received.byMethod).toEqual([{ method: "PAYSTACK", kobo: 2_280_000, count: 1 }, { method: "CASH", kobo: 500_000, count: 1 }]);
    expect(r.collectionRate).toBeCloseTo(2_780_000 / 3_655_000);
    expect(r.arpuKobo).toBe(1_827_500);
    expect(r.subscribers).toMatchObject({ added: 1, suspended: 1, live: 1, suspendedNow: 1 });
  });

  it("breaks revenue down by plan and router, with a 6-month trend", () => {
    expect(r.byPlan).toEqual([{ plan: "Net Plus", renewals: 1, kobo: 2_280_000, liveNow: 1 }, { plan: "Net Starter", renewals: 1, kobo: 1_375_000, liveNow: 0 }]);
    expect(r.byRouter).toEqual([{ router: "Alagbole-core", renewals: 1, kobo: 2_280_000 }, { router: "No router", renewals: 1, kobo: 1_375_000 }]);
    expect(r.trend.map((t) => t.month)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(r.trend.at(-2)).toEqual({ month: "2026-10", billedKobo: 1_375_000, receivedKobo: 1_000_000 });
  });

  it("lists who is suspended longest and what they owe", () => {
    // Bayo's wallet: +10,000 +5,000 −13,750 −13,750 = −12,500; owes one month (13,750) + 12,500.
    expect(r.longestSuspended).toEqual([expect.objectContaining({ customer: "Bayo Ade", plan: "Net Starter", days: 14, owedKobo: 2_625_000 })]);
    expect(r.owed).toEqual({ customers: 1, kobo: 2_625_000 });
  });

  it("is for administrators, with CSV", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await GET(request("/api/billing/reports?month=2026-11")))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await GET(request("/api/billing/reports?month=2026-13")))!.status).toBe(400);
    expect((await readJson<MonthlyReport>(await GET(request("/api/billing/reports?month=2026-11")))).body.billed.kobo).toBe(3_655_000);
    const csv = await (await GET(request("/api/billing/reports?month=2026-11&format=csv")))!.text();
    expect(csv).toContain("\"Billed (renewals), NGN\",36550.00");
    expect(csv).toContain("Net Plus,1,22800.00,1");
  });
});

describe("monthly summary on Telegram", () => {
  it("goes out once on the 1st, after the daily time, with last month's figures", async () => {
    await prisma.nmsAlertPreference.create({ data: { userId: a.users.ORG_ADMIN.id, organizationId: a.id, telegramChatId: `77${a.tag}` } });
    await prisma.organization.update({ where: { id: a.id }, data: { settings: { billingDigest: { enabled: true, at: "08:00", toAdmins: true, groupIds: [], monthly: true } } } });
    const sent: string[] = [];
    // Other test organizations may have summaries switched on too: keep only this one's chat.
    const send = async (chat: string, html: string) => { if (chat === `77${a.tag}`) sent.push(html); };
    const mine = async (now: string) => (await sendDueDigests(L(now), send)).filter((x) => x.organizationId === a.id);
    expect(await mine("2026-11-30T09:00:00Z")).toHaveLength(1); // daily only
    expect(sent.some((h) => h.includes("Revenue ·"))).toBe(false);
    const first = await mine("2026-12-01T07:30:00Z"); // 08:30 on 1 December
    expect(first.map((x) => !!x.monthly)).toEqual([false, true]);
    const monthly = sent.find((h) => h.includes("<b>Revenue · 2026-11</b>"))!;
    expect(monthly).toContain("Received <b>₦27,800</b>");
    expect(monthly).toContain("collected 76 %");
    expect(await mine("2026-12-01T10:00:00Z")).toHaveLength(0);
  });
});
