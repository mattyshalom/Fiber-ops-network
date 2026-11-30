import { describe, expect, it } from "vitest";
import {
  createServiceTracer,
  indexCustomerDropEnds,
  traceCustomerToPop,
  type ServiceTraceStep,
  type TraceConnection,
  type TraceEndpoint,
  type TraceSplitter,
} from "@/lib/fiber-graph";

/*
 * The service trace was changed to build the graph once and reuse it
 * (docs/performance-baseline.md). This is the previous implementation,
 * copied verbatim, so the new one can be checked against it exactly.
 */
// prettier-ignore
function referenceTraceCustomerToPop(
  endpoints: TraceEndpoint[],
  connections: TraceConnection[],
  splitters: TraceSplitter[],
  startEndpointId: string,
) {
  type Edge = { to: string; step: ServiceTraceStep };
  const adjacency = new Map<string, Edge[]>();
  const endpointsByStrand = new Map<string, TraceEndpoint[]>();
  for (const endpoint of endpoints) {
    adjacency.set(endpoint.id, []);
    const strandEndpoints = endpointsByStrand.get(endpoint.strandId) ?? [];
    strandEndpoints.push(endpoint);
    endpointsByStrand.set(endpoint.strandId, strandEndpoints);
  }

  const link = (from: string, to: string, step: ServiceTraceStep) => {
    adjacency.get(from)?.push({ to, step });
    adjacency.get(to)?.push({ to: from, step });
  };

  for (const strandEndpoints of endpointsByStrand.values()) {
    if (strandEndpoints.length !== 2) continue;
    const [first, second] = strandEndpoints;
    link(first.id, second.id, {
      kind: "CABLE",
      label: `${first.cableCode} · F${String(first.strandNumber).padStart(2, "0")}`,
      cableId: first.cableId,
      strandId: first.strandId,
    });
  }
  for (const connection of connections) {
    if (connection.status !== "COMMISSIONED") continue;
    link(connection.endpointAId, connection.endpointBId, {
      kind: "SPLICE",
      label: connection.box ? `Splice at ${connection.box.name}` : "Splice (location not recorded)",
    });
  }
  for (const splitter of splitters) {
    if (splitter.status !== "COMMISSIONED") continue;
    for (const output of splitter.outputs) {
      if (!output.endpointId) continue;
      link(splitter.inputEndpointId, output.endpointId, {
        kind: "SPLITTER",
        label: `${splitter.name} · output ${output.number} · 1:${splitter.ratio}`,
        splitterRatio: splitter.ratio,
      });
    }
  }

  const predecessor = new Map<string, { from: string; step: ServiceTraceStep }>();
  const distance = new Map<string, number>([[startEndpointId, 0]]);
  const queue = [startEndpointId];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    for (const edge of adjacency.get(current) ?? []) {
      if (distance.has(edge.to)) continue;
      predecessor.set(edge.to, { from: current, step: edge.step });
      distance.set(edge.to, (distance.get(current) ?? 0) + 1);
      queue.push(edge.to);
    }
  }

  const endpointById = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const reachablePops = endpoints.filter(({ id, asset }) => distance.has(id) && asset?.type === "POP");
  const reachedBoxes = endpoints
    .filter(({ id, asset }) => distance.has(id) && asset && asset.type !== "CABLE")
    .map(({ asset }) => ({ id: asset!.id, code: asset!.code, name: asset!.name, type: asset!.type }));
  const boxes = Array.from(new Map(reachedBoxes.map((box) => [box.id, box])).values());
  const destination = reachablePops[0]?.id ?? [...distance.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? startEndpointId;
  const reverseSteps: ServiceTraceStep[] = [];
  const reverseEndpoints: string[] = [destination];
  let cursor = destination;
  while (cursor !== startEndpointId) {
    const previous = predecessor.get(cursor);
    if (!previous) break;
    reverseSteps.push(previous.step);
    cursor = previous.from;
    reverseEndpoints.push(cursor);
  }
  const pathBoxes: { id: string; code: string; name: string; type: string }[] = [];
  for (const endpointId of reverseEndpoints.reverse()) {
    const asset = endpointById.get(endpointId)?.asset;
    if (asset && asset.type !== "CABLE" && pathBoxes[pathBoxes.length - 1]?.id !== asset.id) {
      pathBoxes.push({ id: asset.id, code: asset.code, name: asset.name, type: asset.type });
    }
  }
  const route = reverseSteps.reverse();
  const destinationEndpoint = endpointById.get(destination);
  if (destinationEndpoint?.asset?.type === "POP") {
    route.push({ kind: "POP", label: `${destinationEndpoint.asset.name} (${destinationEndpoint.asset.code})` });
  }

  return {
    status: reachablePops.length > 1 ? "AMBIGUOUS" : reachablePops.length ? "CONNECTED" : "INCOMPLETE",
    route,
    reachablePops: reachablePops.map(({ asset }) => ({
      id: asset!.id,
      code: asset!.code,
      name: asset!.name,
    })),
    reachedBoxes: boxes,
    pathBoxes,
    reachedEndpointIds: Array.from(distance.keys()),
  };
}

// Deterministic pseudo-random networks.
function makeRandom(seed: number) {
  let state = seed;
  return () => { state = (state * 1664525 + 1013904223) % 2 ** 32; return state / 2 ** 32; };
}

function randomNetwork(seed: number) {
  const rand = makeRandom(seed);
  const int = (n: number) => Math.floor(rand() * n);
  const assets = [
    { id: "pop-1", code: "POP-1", name: "PoP one", type: "POP" },
    { id: "pop-2", code: "POP-2", name: "PoP two", type: "POP" },
    { id: "cl-1", code: "CL-1", name: "Closure one", type: "CLOSURE" },
    { id: "cl-2", code: "CL-2", name: "Closure two", type: "CLOSURE" },
    { id: "fat-1", code: "FAT-1", name: "FAT one", type: "TERMINAL" },
    { id: "cab-x", code: "CAB-X", name: "Cable as box", type: "CABLE" },
  ];
  const endpoints: TraceEndpoint[] = [];
  const strands = 6 + int(14);
  for (let s = 0; s < strands; s += 1) {
    const ends = int(10) === 0 ? 1 : int(12) === 0 ? 3 : 2; // some strands with 1 or 3 ends
    for (let e = 0; e < ends; e += 1) {
      endpoints.push({
        id: `ep-${s}-${e}`, strandId: `st-${s}`, end: e === 0 ? "A" : "B", cableCode: `C${int(4)}`, strandNumber: 1 + int(24),
        cableId: int(5) === 0 ? undefined : `cable-${int(4)}`,
        asset: int(3) === 0 ? null : assets[int(assets.length)],
        customerId: int(4) === 0 ? `cust-${int(3)}` : null,
      });
    }
  }
  // Duplicate ids and endpoints listed out of strand order.
  if (int(2) === 0 && endpoints.length > 3) endpoints.push({ ...endpoints[int(endpoints.length)], asset: assets[int(assets.length)] });
  for (let i = endpoints.length - 1; i > 0; i -= 1) { const j = int(i + 1); [endpoints[i], endpoints[j]] = [endpoints[j], endpoints[i]]; }
  const ids = endpoints.map((e) => e.id);
  const anyId = () => (int(15) === 0 ? "missing-endpoint" : ids[int(ids.length)]);
  const connections: TraceConnection[] = Array.from({ length: int(strands) }, () => ({
    endpointAId: anyId(), endpointBId: anyId(), status: int(5) === 0 ? "PROPOSED" : "COMMISSIONED",
    box: int(3) === 0 ? null : { code: "CL-1", name: "Closure one" },
  }));
  const splitters: TraceSplitter[] = Array.from({ length: int(3) }, (_, k) => ({
    name: `SPL-${k}`, ratio: [2, 4, 8, 16, 32][int(5)], status: int(6) === 0 ? "PROPOSED" : "COMMISSIONED",
    inputEndpointId: anyId(), outputs: Array.from({ length: 1 + int(4) }, (_, o) => ({ number: o + 1, endpointId: anyId() })),
  }));
  return { endpoints, connections, splitters, ids };
}

describe("service tracer (graph built once)", () => {
  it("matches the previous per-call implementation on 300 random networks, from every endpoint", () => {
    let traces = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const { endpoints, connections, splitters, ids } = randomNetwork(seed);
      const tracer = createServiceTracer(endpoints, connections, splitters);
      for (const start of [...new Set(ids), "missing-endpoint"]) {
        const expected = referenceTraceCustomerToPop(endpoints, connections, splitters, start);
        expect(tracer.trace(start)).toEqual(expected);
        expect(traceCustomerToPop(endpoints, connections, splitters, start)).toEqual(expected);
        traces += 1;
      }
    }
    expect(traces).toBeGreaterThan(3000);
  }, 30_000); // 300 networks: slow when the whole suite runs at once

  it("returns independent results for repeated traces from one tracer", () => {
    const { endpoints, connections, splitters, ids } = randomNetwork(7);
    const tracer = createServiceTracer(endpoints, connections, splitters);
    const first = tracer.trace(ids[0]);
    first.route.push({ kind: "POP", label: "mutated" } as ServiceTraceStep);
    expect(tracer.trace(ids[0])).toEqual(referenceTraceCustomerToPop(endpoints, connections, splitters, ids[0]));
  });

  it("finds a customer drop end like Array.find (first match wins)", () => {
    const endpoints = [
      { id: "x", strandId: "s1", customerId: null },
      { id: "first", strandId: "s1", customerId: "c1" },
      { id: "second", strandId: "s1", customerId: "c1" },
      { id: "other", strandId: "s2", customerId: "c1" },
    ];
    const find = indexCustomerDropEnds(endpoints);
    expect(find("c1", "s1")?.id).toBe("first");
    expect(find("c1", "s2")?.id).toBe("other");
    expect(find("c2", "s1")).toBeUndefined();
  });
});
