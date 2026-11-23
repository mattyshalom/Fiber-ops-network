import { describe, expect, it } from "vitest";
import { addMonths, breakerTrips, chargeFor, DEFAULT_BILLING_SETTINGS as S, inSuspensionWindow, planCustomer, readBillingSettings, remindersFor, type CycleSub } from "@/lib/billing/cycle";

const TZ = "Africa/Lagos"; // UTC+1, no daylight saving
const at = (iso: string) => new Date(iso);
const plan = { name: "Net Plus", priceKobo: 2_280_000, vatPercent: 7.5, vatInclusive: true };
const sub = (over: Partial<CycleSub> = {}): CycleSub => ({ id: "s1", status: "ACTIVE", paidUntil: at("2026-11-24T10:00:00Z"), graceDays: 2, neverSuspend: false, plan, ...over });
const kinds = (r: ReturnType<typeof planCustomer>) => r.steps.map((s) => s.kind);
const noon = at("2026-11-24T11:00:00Z"); // 12:00 Lagos, a Tuesday

describe("calendar months and suspension hours", () => {
  it("adds calendar months in local time; the 31st becomes the last day", () => {
    expect(addMonths(at("2026-01-31T22:59:59Z"), 1, TZ).toISOString()).toBe("2026-02-28T22:59:59.000Z"); // 23:59:59 Lagos, 31 Jan → 28 Feb
    expect(addMonths(at("2026-11-24T10:00:00Z"), 1, TZ).toISOString()).toBe("2026-12-24T10:00:00.000Z");
    expect(addMonths(at("2026-12-15T10:00:00Z"), 1, TZ).toISOString()).toBe("2027-01-15T10:00:00.000Z");
  });
  it("suspends only between 09:00 and 19:00 Lagos time, on the chosen days", () => {
    expect(inSuspensionWindow(at("2026-11-24T07:59:00Z"), S, TZ)).toBe(false); // 08:59
    expect(inSuspensionWindow(at("2026-11-24T08:00:00Z"), S, TZ)).toBe(true); // 09:00
    expect(inSuspensionWindow(at("2026-11-24T17:59:00Z"), S, TZ)).toBe(true); // 18:59
    expect(inSuspensionWindow(at("2026-11-24T18:00:00Z"), S, TZ)).toBe(false); // 19:00
    expect(inSuspensionWindow(at("2026-11-29T11:00:00Z"), { ...S, suspendDays: [1, 2, 3, 4, 5, 6] }, TZ)).toBe(false); // Sunday off
  });
  it("adds VAT only when the price excludes it; settings fall back to safe defaults", () => {
    expect(chargeFor(plan)).toBe(2_280_000);
    expect(chargeFor({ ...plan, vatInclusive: false })).toBe(2_451_000);
    expect(readBillingSettings({})).toMatchObject({ mode: "DRY_RUN", graceDays: 2, suspendFrom: "09:00", suspendTo: "19:00", breakerPercent: 5 });
    expect(readBillingSettings({ billing: { mode: "LIVE", graceDays: "x" } }).mode).toBe("DRY_RUN"); // invalid → defaults
  });
});

describe("the cycle for one customer", () => {
  it("renews from the paid-up date when the wallet covers it (no gap)", () => {
    const r = planCustomer([sub()], 3_000_000, noon, S, TZ);
    expect(r.steps).toEqual([expect.objectContaining({ kind: "RENEW", amountKobo: 2_280_000, from: at("2026-11-24T10:00:00Z"), to: at("2026-12-24T10:00:00Z") })]);
    expect(r.balanceAfter).toBe(720_000);
  });
  it("goes into grace when unpaid, and is suspended after the grace days — inside suspension hours only", () => {
    expect(kinds(planCustomer([sub()], 0, noon, S, TZ))).toEqual(["GRACE"]);
    const late = at("2026-11-26T11:00:00Z"); // 2 days and an hour after
    expect(kinds(planCustomer([sub({ status: "GRACE" })], 0, late, S, TZ))).toEqual(["SUSPEND"]);
    expect(kinds(planCustomer([sub({ status: "GRACE" })], 0, at("2026-11-26T21:00:00Z"), S, TZ))).toEqual(["WAIT"]); // 22:00 Lagos
    expect(kinds(planCustomer([sub({ status: "GRACE", neverSuspend: true })], 0, late, S, TZ))).toEqual([]);
    expect(kinds(planCustomer([sub({ neverSuspend: true })], 0, late, S, TZ))).toEqual(["GRACE"]);
  });
  it("a payment reactivates a suspended service from now (no charge for the suspended days)", () => {
    const now = at("2026-12-10T11:00:00Z");
    const r = planCustomer([sub({ status: "SUSPENDED" })], 2_280_000, now, S, TZ);
    expect(r.steps).toEqual([expect.objectContaining({ kind: "RENEW", from: now, to: at("2027-01-10T11:00:00Z"), before: "SUSPENDED" })]);
    expect(kinds(planCustomer([sub({ status: "SUSPENDED" })], 1_000_000, now, S, TZ))).toEqual([]); // not enough: stays suspended
    expect(kinds(planCustomer([sub({ status: "PENDING", paidUntil: null })], 2_280_000, now, S, TZ))).toEqual(["RENEW"]);
  });
  it("staff moving the date forward reactivates; terminated services are left alone", () => {
    expect(kinds(planCustomer([sub({ status: "SUSPENDED", paidUntil: at("2026-12-31T00:00:00Z") })], 0, noon, S, TZ))).toEqual(["ACTIVATE"]);
    expect(kinds(planCustomer([sub({ status: "TERMINATED" })], 9_000_000, noon, S, TZ))).toEqual([]);
  });
  it("shares one wallet across services, oldest due first, and pays several months if due", () => {
    const a = sub({ id: "a", paidUntil: at("2026-11-20T10:00:00Z") });
    const b = sub({ id: "b", paidUntil: at("2026-11-23T10:00:00Z") }); // still within its 2 grace days
    const r = planCustomer([b, a], 2_500_000, noon, S, TZ);
    expect(r.steps.map((s) => `${s.kind}:${s.subscriptionId}`)).toEqual(["RENEW:a", "GRACE:b"]);
    const behind = planCustomer([sub({ paidUntil: at("2026-09-24T10:00:00Z") })], 10_000_000, noon, S, TZ);
    expect(kinds(behind)).toEqual(["RENEW", "RENEW", "RENEW"]); // Sep→Oct, Oct→Nov, Nov→Dec
  });
});

describe("reminders and the circuit breaker", () => {
  it("reminds 5 and 1 days before, only when the wallet will not cover the renewal", () => {
    const s = sub({ paidUntil: at("2026-11-28T10:00:00Z") });
    expect(remindersFor(s, 0, noon, S)).toEqual(["DUE_5D"]);
    expect(remindersFor(s, 0, at("2026-11-27T12:00:00Z"), S)).toEqual(["DUE_1D"]);
    expect(remindersFor(s, 2_280_000, noon, S)).toEqual([]);
    expect(remindersFor(sub({ paidUntil: at("2026-12-20T10:00:00Z") }), 0, noon, S)).toEqual([]);
  });
  it("trips only above both the share and the minimum", () => {
    expect(breakerTrips(10, 50, S)).toBe(false); // 20 % but only 10
    expect(breakerTrips(11, 1000, S)).toBe(false); // 1.1 %
    expect(breakerTrips(60, 1000, S)).toBe(true);
  });
});
