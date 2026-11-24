import { describe, expect, it } from "vitest";
import { quote } from "@/lib/billing/plan-change";

const TZ = "Africa/Lagos";
const plan = (id: string, naira: number) => ({ id, name: id, priceKobo: naira * 100, vatPercent: 7.5, vatInclusive: true });
const starter = plan("Net Starter", 13_750); const plus = plan("Net Plus", 22_800);
// Paid 1 Nov → 1 Dec (30 days); today is 16 Nov 10:00 → 15 days left (half the period).
const sub = { status: "ACTIVE", paidUntil: new Date("2026-12-01T10:00:00Z"), plan: starter, pendingPlanId: null as string | null };
const now = new Date("2026-11-16T10:00:00Z");

describe("changing plan", () => {
  it("upgrades now for the price difference over the days left", () => {
    expect(quote(sub, plus, now, TZ)).toEqual({ kind: "UPGRADE_NOW", chargeKobo: Math.round((2_280_000 - 1_375_000) / 2), daysLeft: 15 });
  });
  it("downgrades at the next renewal, with nothing to pay", () => {
    expect(quote({ ...sub, plan: plus }, starter, now, TZ)).toEqual({ kind: "AT_RENEWAL", effective: sub.paidUntil });
  });
  it("changes a service that is not live at once, free; choosing the current plan cancels a pending change", () => {
    expect(quote({ ...sub, status: "SUSPENDED" }, plus, now, TZ)).toEqual({ kind: "NOW_FREE" });
    expect(quote({ ...sub, paidUntil: new Date("2026-11-10T00:00:00Z") }, plus, now, TZ)).toEqual({ kind: "NOW_FREE" });
    expect(quote({ ...sub, pendingPlanId: "x" }, starter, now, TZ)).toEqual({ kind: "CANCEL_PENDING" });
    expect(() => quote(sub, starter, now, TZ)).toThrow(/already on this plan/);
  });
});
