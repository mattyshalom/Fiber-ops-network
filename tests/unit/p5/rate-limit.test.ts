import { beforeEach, describe, expect, it } from "vitest";
import { checkRateLimit, resetRateLimits } from "@/lib/rate-limit";

const rule = { name: "unit", limit: 3, windowMs: 60_000 };

describe("checkRateLimit", () => {
  beforeEach(() => resetRateLimits());

  it("allows up to the limit inside the window, then refuses with the wait until the oldest hit expires", () => {
    const t0 = 1_000_000;
    expect([0, 1, 2].map((i) => checkRateLimit(rule, "u", t0 + i * 1000).allowed)).toEqual([true, true, true]);
    const refused = checkRateLimit(rule, "u", t0 + 10_000);
    expect(refused).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 50 });
  });

  it("slides: once the oldest hit leaves the window a new attempt is allowed", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < 3; i += 1) checkRateLimit(rule, "u", t0 + i);
    expect(checkRateLimit(rule, "u", t0 + 60_000).allowed).toBe(true);
  });

  it("keeps subjects and rules independent", () => {
    for (let i = 0; i < 3; i += 1) checkRateLimit(rule, "a", 0);
    expect(checkRateLimit(rule, "b", 0).allowed).toBe(true);
    expect(checkRateLimit({ ...rule, name: "other" }, "a", 0).allowed).toBe(true);
  });
});
