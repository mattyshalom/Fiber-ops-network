import { describe, expect, it } from "vitest";
import { buildDownstream, type DsEndpoint, type DsGraph } from "@/lib/nms/fibre-downstream";

/*
 *  PoP-A ── FDR F1 ── CL-1 ═splice═ DST F1 ── FAT-1 [splitter 1:8]
 *                                                 ├ out 1 → DRP-X F1 → customer X
 *                                                 ├ out 2 → DRP-Y F1 → (far end not placed)
 *                                                 └ out 3 (customer Z on the output)
 *         FDR F2 ── CL-1 (no splice: records stop)
 *         FDR F3 ── CL-1 ═splice═ LNK F1 ── PoP-B (boundary)
 *  FAT-1 port 4 (customer W) is fed by DST F1.
 */
const box = (id: string, type: string) => ({ id, code: id.toUpperCase(), name: id, type });
const POP_A = box("pop-a", "POP"), POP_B = box("pop-b", "POP"), CL = box("cl-1", "CLOSURE"), FAT = box("fat-1", "TERMINAL");
let n = 0;
const ep = (id: string, cable: string, strand: number, asset: DsEndpoint["asset"], customerId: string | null = null): DsEndpoint =>
  ({ id, strandId: `${cable}-${strand}`, strandNumber: strand, cableId: cable, cableCode: cable.toUpperCase(), cableName: `${cable} cable ${++n}`, asset, customerId });

const graph: DsGraph = {
  endpoints: [
    ep("f1a", "fdr", 1, POP_A), ep("f1b", "fdr", 1, CL),
    ep("f2a", "fdr", 2, POP_A), ep("f2b", "fdr", 2, CL),
    ep("f3a", "fdr", 3, POP_A), ep("f3b", "fdr", 3, CL),
    ep("d1a", "dst", 1, CL), ep("d1b", "dst", 1, FAT),
    ep("x1a", "drpx", 1, FAT), ep("x1b", "drpx", 1, null, "cust-x"),
    ep("y1a", "drpy", 1, FAT), ep("y1b", "drpy", 1, null),
    ep("z1a", "drpz", 1, FAT),
    ep("l1a", "lnk", 1, CL), ep("l1b", "lnk", 1, POP_B),
    ep("p1", "patch", 1, POP_A), ep("p2", "patch", 1, POP_A),
  ],
  connections: [
    { endpointAId: "f1b", endpointBId: "d1a", box: { id: CL.id, code: CL.code, name: CL.name } },
    { endpointAId: "f3b", endpointBId: "l1a", box: { id: CL.id, code: CL.code, name: CL.name } },
    // A patch lead inside PoP-A from the start strand: must not be followed or reported as another PoP.
    { endpointAId: "f1a", endpointBId: "p1", box: { id: POP_A.id, code: POP_A.code, name: POP_A.name } },
  ],
  splitters: [{ id: "spl-1", name: "SPL-1", ratio: 8, box: { id: FAT.id, code: FAT.code, name: FAT.name }, inputEndpointId: "d1b",
    outputs: [{ number: 1, endpointId: "x1a", customerId: null }, { number: 2, endpointId: "y1a", customerId: null }, { number: 3, endpointId: "z1a", customerId: "cust-z" }] }],
  fatPorts: [{ fat: { id: FAT.id, code: FAT.code, name: FAT.name }, number: 4, customerId: "cust-w", strandId: "dst-1", dropStrandId: null }],
};
const ds = buildDownstream(graph);

describe("fibre downstream of a port", () => {
  it("follows strands, splices and splitter outputs to every customer", () => {
    const r = ds.from(["f1a"]);
    expect(r.customers.map((c) => c.customerId).sort()).toEqual(["cust-w", "cust-x", "cust-z"]);
    expect(r.customers.find((c) => c.customerId === "cust-z")!.via).toBe("SPL-1 output 3 at fat-1");
    expect(r.customers.find((c) => c.customerId === "cust-w")!.via).toBe("fat-1 port 4");
    expect(r.boxes.map((b) => b.id)).toEqual(["cl-1", "fat-1"]);
    expect(r.splitters).toEqual([{ id: "spl-1", name: "SPL-1", ratio: 8, box: "fat-1" }]);
    expect(r.cables.map((c) => c.code).sort()).toEqual(["DRPX", "DRPY", "DRPZ", "DST", "FDR"]);
    expect(r.cables.find((c) => c.code === "FDR")!.strands).toBe(1); // only the lit strand, not the whole cable
    expect(r.pops).toEqual([]); // the patch inside the start PoP is neither crossed nor reported
  });

  it("says where the records stop instead of guessing", () => {
    expect(ds.from(["f1a"]).stops).toEqual([{ label: "DRPY · F01, far end not placed", ends: 1 }]);
    const unspliced = ds.from(["f2a"]);
    expect(unspliced.customers).toEqual([]);
    expect(unspliced.stops).toEqual([{ label: "cl-1 (CL-1)", ends: 1 }]);
  });

  it("stops at another PoP and reports it", () => {
    const r = ds.from(["f3a"]);
    expect(r.pops).toEqual([{ id: "pop-b", code: "POP-B", name: "pop-b" }]);
    expect(r.cables.map((c) => c.code).sort()).toEqual(["FDR", "LNK"]);
  });

  it("never runs back up a splitter from an output", () => {
    const r = ds.from(["x1a"]);
    expect(r.customers.map((c) => c.customerId)).toEqual(["cust-x"]);
    expect(r.splitters).toEqual([]);
  });

  it("adds up several ports (a whole device) without counting twice", () => {
    const r = ds.from(["f1a", "f2a", "f1a"]);
    expect(r.customers).toHaveLength(3);
    expect(r.stops.map((s) => s.label).sort()).toEqual(["DRPY · F01, far end not placed", "cl-1 (CL-1)"]);
    expect(ds.from(["missing"]).customers).toEqual([]);
  });
});
