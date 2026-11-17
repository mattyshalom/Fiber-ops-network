import { describe, expect, it } from "vitest";
import type { ServiceTraceStep } from "@/lib/fiber-graph";
import { buildBudgetPath, cableLength, routeCableIds } from "@/lib/service-trace";

describe("cableLength", () => {
  const line = { type: "LineString", coordinates: [[3.0, 6.0], [3.0, 6.01]] }; // ≈1.11 km north-south

  it("prefers measured, then installed, then geodetic length", () => {
    expect(cableLength({ geometry: line, properties: { measuredOpticalLengthM: 1500, installedLengthM: 1400 } })).toEqual({ lengthMeters: 1500, lengthBasis: "MEASURED" });
    expect(cableLength({ geometry: line, properties: { installedLengthM: 1400 } })).toEqual({ lengthMeters: 1400, lengthBasis: "INSTALLED" });
    const geodetic = cableLength({ geometry: line, properties: {} });
    expect(geodetic.lengthBasis).toBe("GEODETIC");
    expect(geodetic.lengthMeters).toBeGreaterThan(1100);
    expect(geodetic.lengthMeters).toBeLessThan(1125);
  });

  it("ignores non-positive lengths and is UNKNOWN without data", () => {
    expect(cableLength({ geometry: null, properties: { measuredOpticalLengthM: 0 } })).toEqual({ lengthMeters: null, lengthBasis: "UNKNOWN" });
    expect(cableLength(undefined)).toEqual({ lengthMeters: null, lengthBasis: "UNKNOWN" });
  });
});

describe("buildBudgetPath", () => {
  const route: ServiceTraceStep[] = [
    { kind: "CABLE", label: "DROP · F01", cableId: "drop" },
    { kind: "SPLITTER", label: "SPL-1 · 1:8", splitterRatio: 8 },
    { kind: "SPLICE", label: "Splice at C-1" },
    { kind: "CABLE", label: "FEED · F03", cableId: "feed" },
    { kind: "CABLE", label: "FEED · F03 (other end)", cableId: "feed" },
    { kind: "POP", label: "POP-1" },
  ];

  it("maps cables, splices and splitters and skips the PoP marker", () => {
    const cables = new Map([["drop", { geometry: null, properties: { installedLengthM: 120 } }]]);
    expect(buildBudgetPath(route, cables)).toEqual([
      { kind: "CABLE", label: "DROP · F01", lengthMeters: 120, lengthBasis: "INSTALLED" },
      { kind: "SPLITTER", label: "SPL-1 · 1:8", ratio: 8 },
      { kind: "SPLICE", label: "Splice at C-1" },
      { kind: "CABLE", label: "FEED · F03", lengthMeters: null, lengthBasis: "UNKNOWN" },
      { kind: "CABLE", label: "FEED · F03 (other end)", lengthMeters: null, lengthBasis: "UNKNOWN" },
    ]);
  });

  it("lists each referenced cable once", () => {
    expect(routeCableIds(route)).toEqual(["drop", "feed"]);
  });
});
