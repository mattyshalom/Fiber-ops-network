import { describe, expect, it } from "vitest";
import {
  traceCustomerToPop,
  traceFiberComponent,
  type TraceEndpoint,
  type TraceConnection,
} from "@/lib/fiber-graph";

const endpoints: TraceEndpoint[] = [
  { id: "a-start", strandId: "strand-a", end: "A", cableCode: "CAB-A", strandNumber: 1 },
  { id: "a-end", strandId: "strand-a", end: "B", cableCode: "CAB-A", strandNumber: 1 },
  { id: "b-start", strandId: "strand-b", end: "A", cableCode: "CAB-B", strandNumber: 7 },
  { id: "b-end", strandId: "strand-b", end: "B", cableCode: "CAB-B", strandNumber: 7 },
];

describe("fiber graph traversal", () => {
  it("keeps two geographically crossing cables disconnected without a recorded connection", () => {
    const trace = traceFiberComponent(endpoints, [], "a-start");

    expect(trace.reached.map(({ id }) => id)).toEqual(["a-start", "a-end"]);
    expect(trace.disconnectedEnds).toHaveLength(2);
  });

  it("does not include proposed connections in the commissioned trace", () => {
    const proposed: TraceConnection = { endpointAId: "a-end", endpointBId: "b-start", status: "PROPOSED" };

    expect(traceFiberComponent(endpoints, [proposed], "a-start").reached.map(({ id }) => id)).toEqual(["a-start", "a-end"]);
  });

  it("traverses commissioned strand joins in both directions", () => {
    const splice: TraceConnection = { endpointAId: "a-end", endpointBId: "b-start", status: "COMMISSIONED" };

    const trace = traceFiberComponent(endpoints, [splice], "a-start");
    expect(trace.reached.map(({ id }) => id)).toEqual(["a-start", "a-end", "b-start", "b-end"]);
    expect(trace.disconnectedEnds.map(({ id }) => id)).toEqual(["a-start", "b-end"]);
  });
});

const serviceEndpoints: TraceEndpoint[] = [
  { id: "drop-customer", strandId: "drop", end: "A", cableCode: "DROP-01", strandNumber: 1, customerId: "customer-1" },
  { id: "drop-fat", strandId: "drop", end: "B", cableCode: "DROP-01", strandNumber: 1 },
  { id: "distribution-fat", strandId: "distribution", end: "A", cableCode: "DIST-01", strandNumber: 4 },
  { id: "distribution-fdt", strandId: "distribution", end: "B", cableCode: "DIST-01", strandNumber: 4 },
  { id: "feeder-fdt", strandId: "feeder", end: "A", cableCode: "FEED-01", strandNumber: 2 },
  {
    id: "feeder-pop",
    strandId: "feeder",
    end: "B",
    cableCode: "FEED-01",
    strandNumber: 2,
    asset: { id: "pop-1", code: "POP-01", name: "Central PoP", type: "POP" },
  },
];

describe("customer service trace", () => {
  const splice: TraceConnection = {
    endpointAId: "drop-fat",
    endpointBId: "distribution-fat",
    status: "COMMISSIONED",
    box: { code: "FAT-01", name: "FAT 01" },
  };
  const splitter = {
    name: "FDT splitter 1",
    ratio: 8,
    status: "COMMISSIONED",
    inputEndpointId: "feeder-fdt",
    outputs: [{ number: 1, endpointId: "distribution-fdt" }],
  };

  it("traces a customer drop through commissioned splices and splitter ports to a PoP", () => {
    const trace = traceCustomerToPop(serviceEndpoints, [splice], [splitter], "drop-customer");

    expect(trace.status).toBe("CONNECTED");
    expect(trace.reachablePops.map(({ code }) => code)).toEqual(["POP-01"]);
    expect(trace.route.map(({ kind }) => kind)).toEqual(["CABLE", "SPLICE", "CABLE", "SPLITTER", "CABLE", "POP"]);
  });

  it("does not bridge an uncommissioned splice or splitter", () => {
    const trace = traceCustomerToPop(
      serviceEndpoints,
      [{ ...splice, status: "RETIRED" }],
      [{ ...splitter, status: "PROPOSED" }],
      "drop-customer",
    );

    expect(trace.status).toBe("INCOMPLETE");
    expect(trace.reachablePops).toHaveLength(0);
  });
});
