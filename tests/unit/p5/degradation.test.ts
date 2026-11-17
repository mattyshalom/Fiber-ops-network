import { describe, expect, it } from "vitest";
import { closureInstalledAt, computeDegradation, degradationBand, envFactorFor } from "@/lib/p5/degradation";

const NOW = new Date("2026-11-13T00:00:00.000Z");
const yearsAgo = (years: number) => new Date(NOW.getTime() - years * 365.25 * 24 * 60 * 60 * 1000);

describe("computeDegradation", () => {
  // Hand-computed: pct = (years/20)*100 + splices*0.35 (envPenalty = 0)
  it("3 years, 12 splices → 15 + 4.2 = 19.2", () => {
    expect(computeDegradation({ installedAt: yearsAgo(3), spliceCount: 12, now: NOW })).toMatchObject({ degradationPct: 19.2, band: "OK", baseDecayYears: 0.15 });
  });

  it("14 years, 34 splices → 70 + 11.9 = 81.9 (WARNING)", () => {
    expect(computeDegradation({ installedAt: yearsAgo(14), spliceCount: 34, now: NOW })).toMatchObject({ degradationPct: 81.9, band: "WARNING" });
  });

  it("caps age at 20 years and the total at 100", () => {
    expect(computeDegradation({ installedAt: yearsAgo(40), spliceCount: 0, now: NOW }).degradationPct).toBe(100);
    expect(computeDegradation({ installedAt: yearsAgo(20), spliceCount: 30, now: NOW })).toMatchObject({ degradationPct: 100, band: "FAIL" });
  });

  it("treats a future install date and negative splice counts as zero", () => {
    expect(computeDegradation({ installedAt: new Date(NOW.getTime() + 86400000), spliceCount: -5, now: NOW }).degradationPct).toBe(0);
  });

  it("rounds to one decimal place", () => {
    // 1 splice = 0.35 → 0.4 (round half up on 3.5)
    expect(computeDegradation({ installedAt: NOW, spliceCount: 1, now: NOW }).degradationPct).toBe(0.4);
  });

  it("reports envFactor but adds nothing while envPenalty is 0", () => {
    const coastal = computeDegradation({ installedAt: yearsAgo(3), spliceCount: 12, envZone: "Coastal", now: NOW });
    expect(coastal.envFactor).toBe(2);
    expect(coastal.degradationPct).toBe(19.2);
  });
});

describe("degradationBand", () => {
  it.each([
    [0, "OK"], [69.9, "OK"], [70, "WARNING"], [89.9, "WARNING"], [90, "CRITICAL"], [97.9, "CRITICAL"], [98, "FAIL"], [100, "FAIL"],
  ])("%s%% → %s", (pct, band) => {
    expect(degradationBand(pct)).toBe(band);
  });
});

describe("envFactorFor", () => {
  it("maps known zones case-insensitively and defaults to 1.0", () => {
    expect(envFactorFor("AERIAL")).toBe(1.2);
    expect(envFactorFor(" underground ")).toBe(1.5);
    expect(envFactorFor("swamp")).toBe(1);
    expect(envFactorFor(undefined)).toBe(1);
  });
});

describe("closureInstalledAt", () => {
  const created = new Date("2024-01-01T00:00:00.000Z");
  it("uses the profile install date when valid", () => {
    expect(closureInstalledAt({ installedAt: "2020-06-01" }, created)).toEqual(new Date("2020-06-01"));
  });
  it("falls back to asset creation when missing or invalid", () => {
    expect(closureInstalledAt({}, created)).toBe(created);
    expect(closureInstalledAt({ installedAt: "not a date" }, created)).toBe(created);
    expect(closureInstalledAt(null, created)).toBe(created);
  });
});
