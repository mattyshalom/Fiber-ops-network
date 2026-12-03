import { describe, expect, it } from "vitest";
import { change, closeProblems, vatInside } from "@/lib/billing/overview";

describe("accounts overview figures", () => {
  it("VAT inside a VAT-inclusive amount; none without a rate", () => {
    expect(vatInside(1_075_000, 7.5)).toBe(75_000);
    expect(vatInside(1_375_000, 7.5)).toBe(95_930);
    expect(vatInside(1_000_000, null)).toBe(0);
    expect(vatInside(1_000_000, 0)).toBe(0);
  });

  it("change on last month as a fraction; nothing to compare with gives null", () => {
    expect(change(1_200, 1_000)).toBeCloseTo(0.2);
    expect(change(800, 1_000)).toBeCloseTo(-0.2);
    expect(change(500, 0)).toBeNull();
  });

  it("days that need a close: paid and not closed, or changed after the close; today is not due yet", () => {
    const paid = [
      { day: "2026-12-01", kobo: 100, count: 1 }, { day: "2026-12-02", kobo: 200, count: 2 },
      { day: "2026-12-03", kobo: 300, count: 1 }, { day: "2026-11-30", kobo: 50, count: 1 },
    ];
    const closes = [{ day: "2026-12-01", totalKobo: 100 }, { day: "2026-12-02", totalKobo: 150 }];
    expect(closeProblems(paid, closes, "2026-12-03")).toEqual({ notClosed: ["2026-11-30"], changed: ["2026-12-02"] });
  });
});
