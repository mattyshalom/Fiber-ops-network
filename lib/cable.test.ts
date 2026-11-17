import { describe, expect, it } from "vitest";
import { tubeAssignments, tubeNumberForStrand } from "@/lib/cable";

describe("buffer tube assignment", () => {
  it("assigns a 24F cable with 4 tubes in blocks of 6", () => {
    expect(tubeNumberForStrand(1, 24, 4)).toBe(1);
    expect(tubeNumberForStrand(6, 24, 4)).toBe(1);
    expect(tubeNumberForStrand(7, 24, 4)).toBe(2);
    expect(tubeNumberForStrand(12, 24, 4)).toBe(2);
    expect(tubeNumberForStrand(13, 24, 4)).toBe(3);
    expect(tubeNumberForStrand(24, 24, 4)).toBe(4);
  });

  it("assigns a 12F cable with 2 tubes in blocks of 6", () => {
    expect(tubeNumberForStrand(1, 12, 2)).toBe(1);
    expect(tubeNumberForStrand(6, 12, 2)).toBe(1);
    expect(tubeNumberForStrand(7, 12, 2)).toBe(2);
    expect(tubeNumberForStrand(12, 12, 2)).toBe(2);
  });

  it("handles tube counts that do not divide evenly", () => {
    // 8 strands over 3 tubes → 3 per tube: 1-3, 4-6, 7-8
    expect(tubeNumberForStrand(3, 8, 3)).toBe(1);
    expect(tubeNumberForStrand(4, 8, 3)).toBe(2);
    expect(tubeNumberForStrand(7, 8, 3)).toBe(3);
    expect(tubeNumberForStrand(8, 8, 3)).toBe(3);
  });

  it("rejects out-of-range inputs", () => {
    expect(() => tubeNumberForStrand(0, 24, 4)).toThrow(RangeError);
    expect(() => tubeNumberForStrand(25, 24, 4)).toThrow(RangeError);
    expect(() => tubeNumberForStrand(1, 24, 0)).toThrow(RangeError);
    expect(() => tubeNumberForStrand(1, 24, 25)).toThrow(RangeError);
  });

  it("returns no assignments when the tube count is not recorded", () => {
    expect(tubeAssignments(24, null).size).toBe(0);
    expect(tubeAssignments(24, 4).size).toBe(24);
  });
});
