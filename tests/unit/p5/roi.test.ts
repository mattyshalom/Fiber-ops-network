import { describe, expect, it } from "vitest";
import { computeRoi, DEFAULT_ROI_ASSUMPTIONS, homesPassedFromFats, isAccessTerminal, readRoiAssumptions, roiToCsv, type CostInput, type RoiAssumptions } from "@/lib/p5/roi";

const override = (value: number) => homesPassedFromFats([], value);
const assume = (patch: Partial<RoiAssumptions>): RoiAssumptions => ({ ...DEFAULT_ROI_ASSUMPTIONS, ...patch });

// The demo project's real BOQ v1: cables 1000 × 800; splitters 50 × 10,000 + 20 × 16,000; closures 10 × 25,000; labour 128 h × 5,000.
const DEMO_BOQ: CostInput = { source: "BOQ", boqVersion: 1, currency: "NGN", cables: 800_000, equipment: 1_070_000, labor: 640_000, permits: 0 };

describe("computeRoi", () => {
  it("uses the BOQ, adds contingency and pays back in month 1 with immediate take-up", () => {
    // 1,000 homes × 35% = 350 subscribers × ₦8,500 = ₦2,975,000/month
    const r = computeRoi(assume({ rampMonths: 0 }), override(1000), DEMO_BOQ);
    expect(r.subscribersAtFullTakeUp).toBe(350);
    expect(r.monthlyRevenueAtFullTakeUp).toBe(2_975_000);
    expect(r.totalRevenue).toBe(178_500_000); // × 60 months
    expect(r.costSubtotal).toBe(2_510_000);
    expect(r.contingency).toBe(251_000);
    expect(r.totalCost).toBe(2_761_000);
    expect(r.netRoi).toBe(175_739_000);
    expect([r.paybackMonths, r.paybackYears]).toEqual([1, 0.1]);
  });

  it("ramps take-up linearly over 12 months", () => {
    // month m earns 350 × m/12 × 8,500 = 247,916.67 × m
    // year 1: 247,916.67 × 78 = 19,337,500; months 13–60: 48 × 2,975,000 = 142,800,000
    const r = computeRoi(assume({ rampMonths: 12 }), override(1000), DEMO_BOQ);
    expect(r.totalRevenue).toBeCloseTo(162_137_500, 2);
    // cumulative after m months = 247,916.67 × m(m+1)/2: m=4 → 2,479,167 < 2,761,000; m=5 → 3,718,750 ≥
    expect(r.paybackMonths).toBe(5);
    expect(r.paybackYears).toBe(0.4);
    expect(r.cumulativeByYear[0]).toEqual({ month: 12, revenue: 19_337_500 });
    expect(r.cumulativeByYear).toHaveLength(5);
  });

  it("corrects the spec's worked example (2,400 homes, 2.4 km, ₦12M/km, 60 months, no ramp)", () => {
    const r = computeRoi(assume({ rampMonths: 0 }), override(2400), { source: "ESTIMATE", currency: "NGN", cableKm: 2.4 });
    expect(r.subscribersAtFullTakeUp).toBe(840);
    expect(r.monthlyRevenueAtFullTakeUp).toBe(7_140_000);
    expect(r.totalRevenue).toBe(428_400_000); // the spec's ₦42.84M multiplies by 6, not 60
    expect(r.totalCost).toBe(31_680_000); // 28.8M + 10% contingency
    expect(r.paybackMonths).toBe(5); // 4 × 7.14M = 28.56M < 31.68M ≤ 5 × 7.14M; the spec's "4.0 years" divides by 12 twice
    expect(r.notes.join(" ")).toMatch(/No BOQ: construction is estimated as 2\.4 km/);
  });

  it("builds a waterfall that ends at the net return", () => {
    const r = computeRoi(assume({ rampMonths: 0 }), override(1000), { ...DEMO_BOQ, permits: 150_000 });
    expect(r.waterfall.map((l) => [l.key, l.amount])).toEqual([
      ["revenue", 178_500_000], ["cables", -800_000], ["equipment", -1_070_000], ["labor", -640_000], ["permits", -150_000], ["contingency", -266_000], ["net", 175_574_000], // 178.5M − 2.66M − 0.266M
    ]);
    const lastCost = r.waterfall[r.waterfall.length - 2];
    expect(lastCost.cumulative).toBe(r.netRoi);
  });

  it("reports no payback when revenue never covers cost", () => {
    const r = computeRoi(assume({ horizonMonths: 12 }), override(10), { ...DEMO_BOQ });
    expect(r.paybackMonths).toBeNull();
    expect(r.paybackYears).toBeNull();
    expect(r.netRoi).toBeLessThan(0);
  });
});

describe("isAccessTerminal", () => {
  it("counts FAT and TERMINAL access boxes but not POP equipment stored as TERMINAL", () => {
    expect(isAccessTerminal({ type: "FAT", properties: {} })).toBe(true);
    expect(isAccessTerminal({ type: "TERMINAL", properties: { portCapacity: 8 } })).toBe(true);
    expect(isAccessTerminal({ type: "TERMINAL", properties: { equipmentType: "RACK", popId: "p" } })).toBe(false);
    expect(isAccessTerminal({ type: "CLOSURE", properties: null })).toBe(false);
  });
});

describe("homesPassedFromFats", () => {
  it("uses recorded capacity, then recorded ports, and counts FATs with neither", () => {
    const h = homesPassedFromFats([{ portCapacity: 16, recordedPorts: 3 }, { portCapacity: "8", recordedPorts: 0 }, { portCapacity: null, recordedPorts: 5 }, { portCapacity: 0, recordedPorts: 0 }], null);
    expect(h).toEqual({ value: 29, source: "FAT_PORTS", fats: { total: 4, withCapacity: 2, fromPortRecords: 1, withoutPorts: 1 } });
  });
  it("prefers a planner override", () => {
    expect(homesPassedFromFats([{ portCapacity: 16, recordedPorts: 0 }], 500)).toMatchObject({ value: 500, source: "OVERRIDE" });
  });
});

describe("readRoiAssumptions", () => {
  it("fills defaults and drops invalid stored values field by field", () => {
    expect(readRoiAssumptions(null)).toEqual(DEFAULT_ROI_ASSUMPTIONS);
    const a = readRoiAssumptions({ takeUpPct: 40, horizonMonths: -5, arpuPerMonth: "lots", homesPassedOverride: 1200 });
    expect([a.takeUpPct, a.horizonMonths, a.arpuPerMonth, a.homesPassedOverride]).toEqual([40, 60, 8500, 1200]);
  });
});

describe("roiToCsv", () => {
  it("writes label,value,unit,source rows and neutralises formula-like text", () => {
    const csv = roiToCsv({ code: "=HYPERLINK(1)", name: "Akute" }, computeRoi(assume({ rampMonths: 0 }), override(1000), DEMO_BOQ));
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe("label,value,unit,source");
    expect(lines[1]).toBe('"Project","\'=HYPERLINK(1) · Akute","",""');
    expect(lines).toContain('"Total cost","2761000","NGN","calculated"');
    expect(lines).toContain('"Cables & fiber","-800000","NGN","BOQ"');
  });
});

describe("cumulativeByMonth", () => {
  it("has one running total per month that ends at total revenue", () => {
    const r = computeRoi(assume({ rampMonths: 12, horizonMonths: 24 }), override(1000), DEMO_BOQ);
    expect(r.cumulativeByMonth).toHaveLength(24);
    expect(r.cumulativeByMonth[11]).toBe(r.cumulativeByYear[0].revenue);
    expect(r.cumulativeByMonth[23]).toBe(r.totalRevenue);
    expect(r.cumulativeByMonth.every((v, i, all) => i === 0 || v >= all[i - 1])).toBe(true);
  });
});
