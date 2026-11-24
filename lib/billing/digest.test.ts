import { describe, expect, it } from "vitest";
import { localDay, localTime } from "@/lib/billing/cycle";
import { renderDigest, type DigestData } from "@/lib/billing/digest";

const base: DigestData = {
  orgName: "ThinkNet <Lagos>", day: "2026-11-23", live: true,
  payments: { count: 3, kobo: 6_255_000, paystackCount: 2, paystackKobo: 4_975_000 },
  renewals: { count: 2, kobo: 3_655_000 }, suspended: 1, reconnected: 2, intoGrace: 4,
  now: { live: 120, grace: 4, suspended: 7, dueSoon: 9 }, dryRun: null,
  attention: { breakerTrips: 0, routerFailures: 0, unmatchedPayments: 0, ticketsNeedReply: 0 },
};

describe("daily billing summary", () => {
  it("says what happened, where services stand, and escapes names", () => {
    const t = renderDigest(base, "https://ops.example.com/");
    expect(t).toContain("<b>Billing summary · 2026-11-23</b>");
    expect(t).toContain("ThinkNet &lt;Lagos&gt; · live");
    expect(t).toContain("<b>₦62,550</b> received in 3 payments (Paystack ₦49,750, office ₦12,800)");
    expect(t).toContain("2 renewals · ₦36,550");
    expect(t).toContain("1 suspended · ✅ 2 reconnected · ⏳ 4 into grace");
    expect(t).toContain("120 live, 4 in grace, 7 suspended · 9 due in the next 2 days");
    expect(t).toContain("Nothing needs attention.");
    expect(t).toContain('<a href="https://ops.example.com/?open=billing">');
  });

  it("lists what needs a person, and the dry run's figures", () => {
    const t = renderDigest({ ...base, live: false, payments: { count: 0, kobo: 0, paystackCount: 0, paystackKobo: 0 }, dryRun: { renew: 5, suspend: 12, blocked: 0 },
      attention: { breakerTrips: 1, routerFailures: 2, unmatchedPayments: 1, ticketsNeedReply: 3 } }, null);
    expect(t).toContain("<b>dry run</b>");
    expect(t).toContain("₦0</b> received in 0 payments\n");
    expect(t).toContain("renew 5, suspend 12");
    expect(t).toContain("circuit breaker stopped suspensions 1 time");
    expect(t).toContain("2 router actions failed");
    expect(t).toContain("1 Paystack payment not matched");
    expect(t).toContain("3 support requests waiting");
    expect(t).not.toContain("<a href");
  });
});

describe("local days", () => {
  it("finds Lagos midnight and the day before", () => {
    const now = new Date("2026-11-24T06:30:00Z"); // 07:30 in Lagos
    expect(localDay(now, "Africa/Lagos")).toEqual({ start: new Date("2026-11-23T23:00:00Z"), date: "2026-11-24" });
    expect(localDay(now, "Africa/Lagos", -1)).toEqual({ start: new Date("2026-11-22T23:00:00Z"), date: "2026-11-23" });
    expect(localDay(new Date("2026-12-01T05:00:00Z"), "Africa/Lagos", -1).date).toBe("2026-11-30");
    expect(localTime(now, "Africa/Lagos")).toBe("07:30");
  });
});
