import { describe, expect, it } from "vitest";
import { classifyCustomers, describeLocation, findFaults, locateDistance } from "@/lib/otdr/analysis";
import { buildFiberPath, type PathCable, type PathConnection, type PathEndpoint, type PathSplitter } from "@/lib/otdr/path";
import type { OtdrEvent } from "@/lib/otdr/types";

/*
 * Topology (north–south along longitude 3.0; 0.01° latitude ≈ 1,112 m):
 *   POP (6.00) ──C1 F01, 1000 m installed── CL1 (6.01) ──C2 F04, 500 m measured── FAT (6.02)
 * C2's map line is drawn FAT→CL1 (reversed) to exercise orientation.
 */
const POP = { id: "pop", code: "POP-1", name: "Akute PoP", point: [3.0, 6.0] as [number, number] };
const CL1 = { id: "cl1", code: "CL-1", name: "Closure 1", point: [3.0, 6.01] as [number, number] };
const FAT = { id: "fat", code: "FAT-1", name: "FAT 1", point: [3.0, 6.02] as [number, number] };
const ep = (id: string, strandId: string, end: string, cableId: string, cableCode: string, strandNumber: number, box: PathEndpoint["box"]): PathEndpoint =>
  ({ id, strandId, end, cableId, cableCode, strandNumber, box });

const endpoints: PathEndpoint[] = [
  ep("a1", "s1", "A", "c1", "C1", 1, POP),
  ep("b1", "s1", "B", "c1", "C1", 1, CL1),
  ep("a2", "s2", "A", "c2", "C2", 4, CL1),
  ep("b2", "s2", "B", "c2", "C2", 4, FAT),
];
const splice: PathConnection = { endpointAId: "b1", endpointBId: "a2", status: "COMMISSIONED" };
const cables = (c2Length: number | null = 500): PathCable[] => [
  { id: "c1", code: "C1", line: [[3.0, 6.0], [3.0, 6.01]], lengthM: 1000, lengthBasis: "INSTALLED" },
  { id: "c2", code: "C2", line: [[3.0, 6.02], [3.0, 6.01]], lengthM: c2Length, lengthBasis: c2Length === null ? "UNKNOWN" : "MEASURED" },
];

describe("buildFiberPath", () => {
  it("walks strands through commissioned splices with cumulative distance", () => {
    const path = buildFiberPath("a1", endpoints, [splice], [], cables());
    expect(path.segments.map((s) => [s.cableCode, s.startM, s.lengthM, s.entryBox?.code, s.exitBox?.code])).toEqual([["C1", 0, 1000, "POP-1", "CL-1"], ["C2", 1000, 500, "CL-1", "FAT-1"]]);
    expect(path.documentedLengthM).toBe(1500);
    expect(path.stop.reason).toBe("END_OF_RECORDS");
    // C2 line re-oriented to start at CL1 (direction of travel)
    expect(path.segments[1].line?.[0]).toEqual([3.0, 6.01]);
    expect(path.segments[1].orientation).toBe("BOX");
  });

  it("ignores proposed splices", () => {
    const path = buildFiberPath("a1", endpoints, [{ ...splice, status: "PROPOSED" }], [], cables());
    expect(path.segments).toHaveLength(1);
    expect(path.stop.reason).toBe("END_OF_RECORDS");
  });

  it("stops at a splitter input but continues from an output to the input", () => {
    const intoSplitter: PathSplitter = { name: "SPL-1", ratio: 8, status: "COMMISSIONED", inputEndpointId: "b1", outputs: [{ endpointId: "a2" }] };
    const down = buildFiberPath("a1", endpoints, [], [intoSplitter], cables());
    expect(down.stop.reason).toBe("SPLITTER");
    expect(down.segments).toHaveLength(1);

    const fromOutput: PathSplitter = { name: "SPL-1", ratio: 8, status: "COMMISSIONED", inputEndpointId: "a2", outputs: [{ endpointId: "b1" }] };
    const up = buildFiberPath("a1", endpoints, [], [fromOutput], cables());
    expect(up.segments.map((s) => s.cableCode)).toEqual(["C1", "C2"]);
    expect(up.segments[1].viaSplitter).toEqual({ name: "SPL-1", ratio: 8 });
  });

  it("stops on ambiguous splices, unknown length and loops", () => {
    const extra = [...endpoints, ep("x", "sx", "A", "cx", "CX", 1, null), ep("y", "sx", "B", "cx", "CX", 1, null)];
    expect(buildFiberPath("a1", extra, [splice, { endpointAId: "b1", endpointBId: "x", status: "COMMISSIONED" }], [], cables()).stop.reason).toBe("AMBIGUOUS_SPLICES");
    const unknown = buildFiberPath("a1", endpoints, [splice], [], cables(null));
    expect(unknown.stop.reason).toBe("UNKNOWN_LENGTH");
    expect(unknown.documentedLengthM).toBe(1000);
    expect(buildFiberPath("a1", endpoints, [splice, { endpointAId: "b2", endpointBId: "a1", status: "COMMISSIONED" }], [], cables()).stop.reason).toBe("LOOP");
    expect(buildFiberPath("nope", endpoints, [], [], cables()).stop.reason).toBe("MISSING_STRAND_END");
  });

  it("assumes end A is the line start when no box is located", () => {
    const bare = [ep("p", "sp", "B", "cp", "CP", 1, null), ep("q", "sp", "A", "cp", "CP", 1, null)];
    const path = buildFiberPath("p", bare, [], [], [{ id: "cp", code: "CP", line: [[3.0, 6.0], [3.0, 6.01]], lengthM: 100, lengthBasis: "MEASURED" }]);
    expect(path.segments[0].orientation).toBe("ASSUMED_A_START");
    expect(path.segments[0].line?.[0]).toEqual([3.0, 6.01]); // launched at end B → travel from the line end
  });
});

describe("locateDistance", () => {
  const path = buildFiberPath("a1", endpoints, [splice], [], cables());

  it("places a distance on the right cable and map position", () => {
    const at = locateDistance(path, 1200);
    if (at.status !== "LOCATED") throw new Error(at.status);
    expect([at.cableCode, at.strandNumber, at.offsetM, at.remainingM]).toEqual(["C2", 4, 200, 300]);
    // 200 / 500 of the way from CL1 (6.01) to FAT (6.02)
    expect(at.point?.[0]).toBeCloseTo(3.0, 9);
    expect(at.point?.[1]).toBeCloseTo(6.014, 6);
    expect(describeLocation(at)).toBe("C2 F04, 200 m from Closure 1 (300 m before FAT 1)");
    expect(at.notes).toEqual([]);
  });

  it("describes events at a box as being at the box", () => {
    expect(describeLocation(locateDistance(path, 1000))).toBe("At Closure 1 (end of C1 F01)");
    expect(describeLocation(locateDistance(path, 0))).toBe("At Akute PoP (start of C1 F01)");
    expect(describeLocation(locateDistance(path, 1500))).toBe("At FAT 1 (end of C2 F04)");
  });

  it("notes installed length on the first cable", () => {
    const at = locateDistance(path, 400);
    if (at.status !== "LOCATED") throw new Error(at.status);
    expect(at.point?.[1]).toBeCloseTo(6.004, 6);
    expect(at.notes.join(" ")).toMatch(/installed length/);
  });

  it("treats a small overshoot past the last box as the fiber end", () => {
    // 1,500 m documented; tolerance max(50 m, 30 m) = 50 m
    expect(describeLocation(locateDistance(path, 1520))).toBe("At FAT 1, the end of the documented fiber (20 m longer than recorded, within tolerance)");
    expect(describeLocation(locateDistance(path, 1600))).toMatch(/^100 m beyond the end of the documented path/);
  });

  it("reports distances beyond the records or past an unknown length", () => {
    expect(locateDistance(path, 1600)).toMatchObject({ status: "BEYOND_RECORDS" });
    expect(locateDistance(buildFiberPath("a1", endpoints, [splice], [], cables(null)), 1200)).toMatchObject({ status: "UNKNOWN_LENGTH", cableCode: "C2" });
    expect(locateDistance(buildFiberPath("nope", endpoints, [], [], cables()), 10)).toMatchObject({ status: "NO_PATH" });
  });
});

describe("findFaults", () => {
  const ev = (index: number, type: OtdrEvent["type"], distanceM: number, lossDb: number | null): OtdrEvent => ({ index, type, rawType: type, distanceM, lossDb, reflectanceDb: null });
  const base = [ev(0, "splice", 500, 0.08), ev(1, "connector", 700, 0.35), ev(2, "splice", 900, 1.5), ev(3, "fault", 1000, 0.6)];

  it("flags high loss and marked faults", () => {
    const { faults } = findFaults([...base, ev(4, "end", 1490, null)], 1500);
    expect(faults.map((f) => [f.eventIndex, f.reason])).toEqual([[2, "HIGH_LOSS"], [3, "MARKED_FAULT"]]);
  });

  it("flags a fiber that ends short of the records as a break", () => {
    // tolerance = max(50 m, 2% of 1500 = 30 m) = 50 m; ends 200 m short
    const { faults } = findFaults([ev(0, "splice", 500, 0.1), ev(1, "end", 1300, null)], 1500);
    expect(faults).toEqual([{ eventIndex: 1, reason: "PREMATURE_END", detail: expect.stringMatching(/200 m before the documented end/) }]);
  });

  it("does not flag an end within tolerance, and warns when the trace is longer than the records", () => {
    expect(findFaults([ev(0, "end", 1460, null)], 1500).faults).toEqual([]);
    expect(findFaults([ev(0, "end", 1600, null)], 1500).warnings.join(" ")).toMatch(/100 m beyond the documented fiber/);
  });

  it("applies per-type attention limits at the boundaries", () => {
    const events = [
      ev(0, "splice", 10, 0.3), ev(1, "splice", 20, 0.31), ev(2, "bend", 30, 0.35),
      ev(3, "connector", 40, 0.75), ev(4, "connector", 50, 0.76), ev(5, "reflective", 60, 0.9),
      ev(6, "other", 70, 0.9), ev(7, "splice", 80, null), ev(8, "end", 90, 0.9),
    ];
    const { faults, attention } = findFaults(events, null);
    expect(faults).toEqual([]);
    expect(attention.map((a) => [a.eventIndex, a.limitDb])).toEqual([[1, 0.3], [2, 0.3], [4, 0.75], [5, 0.75]]);
  });

  it("does not list a fault again as needing attention", () => {
    const { faults, attention } = findFaults([ev(0, "splice", 10, 1.4), ev(1, "fault", 20, 0.5)], null);
    expect(faults.map((f) => f.eventIndex)).toEqual([0, 1]);
    expect(attention).toEqual([]);
  });

  it("skips the end check when the documented length is not a real end", () => {
    expect(findFaults([ev(0, "end", 100, null)], null).faults).toEqual([]);
  });
});

describe("classifyCustomers", () => {
  const route = (strandId: string, cableId: string) => [{ kind: "CABLE" as const, label: "x", strandId, cableId }, { kind: "POP" as const, label: "pop" }];
  it("separates the faulted strand from other strands in the cable", () => {
    const result = classifyCustomers({ cableId: "c2", strandId: "s2" }, [
      { customer: { id: "1", accountRef: "A1", name: "Zed" }, route: route("s2", "c2") },
      { customer: { id: "2", accountRef: "A2", name: "Amy" }, route: route("s2", "c2") },
      { customer: { id: "3", accountRef: "A3", name: "Bea" }, route: route("s9", "c2") },
      { customer: { id: "4", accountRef: "A4", name: "Cal" }, route: route("s5", "c5") },
    ]);
    expect(result.affected.map((c) => c.name)).toEqual(["Amy", "Zed"]);
    expect(result.atRisk.map((c) => c.name)).toEqual(["Bea"]);
  });
});
