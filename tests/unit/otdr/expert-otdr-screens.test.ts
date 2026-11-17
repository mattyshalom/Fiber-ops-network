import { describe, expect, it } from "vitest";
import { findFaults } from "@/lib/otdr/analysis";
import { parseOtdrText } from "@/lib/otdr/parse-text";

/*
 * Real measurements from an ExpertOTDR handheld (screen photos, 2026-11-04),
 * transcribed the way an engineer would type them from the event table.
 * Type icons are written as words. Only rows visible in the photos are used:
 * trace 1 reports 5 events, but rows 5-4 and 5-5 were scrolled off-screen.
 */

// 08:59 — 1310 nm, 80 ns pulse, 2.0 km range, total length 1.0069 km, total loss 1.02 dB
const TRACE_0859_SPACES = `# wavelength: 1310 nm
SN  Type  Dis. km  Loss dB  Total dB  Slope dB/km  Return dB
3-1  reflective      0.0674  0.18  0.21  0.35  59.92
3-2  non-reflective  0.1376  0.46  0.69  0.36  ---
3-3  end             1.0069  ---   1.02  0.38  37.21
`;

// 05:18 — 1310 nm, 160 ns pulse, 8.2 km range, total length 4.0390 km, total loss 4.63 dB
const TRACE_0518_CSV = `# wavelength: 1310
SN,Type,Dis. km,Loss dB,Total dB,Slope dB/km,Return dB
5-1,reflective,1.6919,1.70,2.29,0.35,42.03
5-2,non-reflective,2.0067,0.40,2.81,0.37,---
5-3,non-reflective,2.7229,0.57,3.63,0.35,---
`;

describe("ExpertOTDR event tables", () => {
  it("reads the 08:59 trace typed with spaces, as laid out on screen", () => {
    const trace = parseOtdrText(TRACE_0859_SPACES);
    expect(trace.wavelengthNm).toBe(1310);
    expect(trace.events.map((e) => [e.rawType, e.type, e.distanceM, e.lossDb, e.reflectanceDb])).toEqual([
      ["reflective", "reflective", 67.4, 0.18, -59.92],
      ["non-reflective", "splice", 137.6, 0.46, null],
      ["end", "end", 1006.9, null, -37.21],
    ]);
    expect(trace.fiberEndM).toBe(1006.9);
    expect(trace.warnings).toEqual([]);
  });

  it("reads the 05:18 trace typed as CSV", () => {
    const trace = parseOtdrText(TRACE_0518_CSV);
    expect(trace.events.map((e) => [e.type, e.distanceM, e.lossDb, e.reflectanceDb])).toEqual([
      ["reflective", 1691.9, 1.7, -42.03],
      ["splice", 2006.7, 0.4, null],
      ["splice", 2722.9, 0.57, null],
    ]);
    // Only the visible rows were typed, so there is no end event.
    expect(trace.warnings.join(" ")).toMatch(/No end-of-fiber event/);
  });

  it("flags the 1.70 dB reflective event at 1.69 km and nothing on the 08:59 trace", () => {
    const morning = findFaults(parseOtdrText(TRACE_0518_CSV).events, null);
    expect(morning.faults).toEqual([{ eventIndex: 0, reason: "HIGH_LOSS", detail: "1.7 dB reflective loss exceeds 1 dB." }]);
    expect(findFaults(parseOtdrText(TRACE_0859_SPACES).events, null).faults).toEqual([]);
  });

  it("marks splices above 0.3 dB as needing attention, separate from faults", () => {
    // 05:18: 5-1 (1.70 dB) is a fault, so not repeated here; 5-2 (0.40) and 5-3 (0.57) exceed the 0.3 dB splice limit.
    const morning = findFaults(parseOtdrText(TRACE_0518_CSV).events, null);
    expect(morning.attention.map((a) => [a.eventIndex, a.limitDb])).toEqual([[1, 0.3], [2, 0.3]]);
    expect(morning.attention[1].detail).toBe("0.57 dB is above the 0.3 dB splice limit — consider re-splicing.");
    // 08:59: 3-1 reflective 0.18 dB is under the 0.75 dB connector limit; 3-2 splice 0.46 dB is over 0.3 dB.
    const later = findFaults(parseOtdrText(TRACE_0859_SPACES).events, null);
    expect(later.attention.map((a) => a.eventIndex)).toEqual([1]);
    expect(later.faults).toEqual([]);
  });

  it("checks the 08:59 fiber end against the records", () => {
    const events = parseOtdrText(TRACE_0859_SPACES).events;
    // Records say 1,000 m: within max(50 m, 2%) of the 1,006.9 m end → no break.
    expect(findFaults(events, 1000).faults).toEqual([]);
    // Records say 1,500 m: the fiber ends 493.1 m early → likely break.
    expect(findFaults(events, 1500).faults).toEqual([
      { eventIndex: 2, reason: "PREMATURE_END", detail: expect.stringMatching(/493\.1 m before the documented end/) },
    ]);
  });
});
