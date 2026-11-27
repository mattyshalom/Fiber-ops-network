export type TraceEndpoint = {
  id: string;
  strandId: string;
  end: string;
  cableCode: string;
  strandNumber: number;
  cableId?: string;
  asset?: { id: string; code: string; name: string; type: string } | null;
  customerId?: string | null;
};

export type TraceConnection = {
  endpointAId: string;
  endpointBId: string;
  status: string;
  box?: { code: string; name: string } | null;
};

export type TraceSplitter = {
  name: string;
  ratio: number;
  status: string;
  inputEndpointId: string;
  /** A port output (customer drop, no outgoing core) has no endpoint. */
  outputs: { number: number; endpointId: string | null }[];
};

export type ServiceTraceStep = {
  kind: "CABLE" | "SPLICE" | "SPLITTER" | "POP";
  label: string;
  cableId?: string;
  /** Set on CABLE steps: the strand the service runs on. */
  strandId?: string;
  splitterRatio?: number;
};

export function traceFiberComponent(
  endpoints: TraceEndpoint[],
  connections: TraceConnection[],
  startId: string,
) {
  const adjacency = new Map<string, Set<string>>();
  const endpointsByStrand = new Map<string, string[]>();
  for (const endpoint of endpoints) {
    adjacency.set(endpoint.id, new Set());
    const strandEndpoints = endpointsByStrand.get(endpoint.strandId) ?? [];
    strandEndpoints.push(endpoint.id);
    endpointsByStrand.set(endpoint.strandId, strandEndpoints);
  }

  for (const strandEndpoints of endpointsByStrand.values()) {
    if (strandEndpoints.length !== 2) continue;
    adjacency.get(strandEndpoints[0])?.add(strandEndpoints[1]);
    adjacency.get(strandEndpoints[1])?.add(strandEndpoints[0]);
  }
  for (const connection of connections) {
    if (connection.status !== "COMMISSIONED") continue;
    adjacency.get(connection.endpointAId)?.add(connection.endpointBId);
    adjacency.get(connection.endpointBId)?.add(connection.endpointAId);
  }

  const visited = new Set<string>();
  const queue = [startId];
  while (queue.length) {
    const id = queue.shift();
    if (!id || visited.has(id)) continue;
    visited.add(id);
    for (const adjacent of adjacency.get(id) ?? []) {
      if (!visited.has(adjacent)) queue.push(adjacent);
    }
  }

  const reached = endpoints.filter(({ id }) => visited.has(id));
  const commissionedEndpoints = new Set(
    connections
      .filter(({ status }) => status === "COMMISSIONED")
      .flatMap(({ endpointAId, endpointBId }) => [endpointAId, endpointBId]),
  );
  return {
    reached,
    disconnectedEnds: reached.filter(({ id }) => !commissionedEndpoints.has(id)),
  };
}

export type ServiceTrace = {
  status: "AMBIGUOUS" | "CONNECTED" | "INCOMPLETE";
  route: ServiceTraceStep[];
  reachablePops: { id: string; code: string; name: string }[];
  reachedBoxes: { id: string; code: string; name: string; type: string }[];
  pathBoxes: { id: string; code: string; name: string; type: string }[];
  reachedEndpointIds: string[];
};

/**
 * Builds an organization's fibre graph once and traces any number of
 * customers through it. Each trace only touches the part of the network the
 * customer can reach, so tracing every customer costs about the size of the
 * network rather than customers × network (docs/performance-baseline.md).
 *
 * Results are identical to building the graph per trace: edges are added in
 * the same order (so ties between equal-length paths break the same way), and
 * reachable PoPs and boxes are listed in the order of the endpoints array.
 */
export function createServiceTracer(
  endpoints: TraceEndpoint[],
  connections: TraceConnection[],
  splitters: TraceSplitter[],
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
      if (!output.endpointId) continue; // a port: nothing to follow in the fibre records
      link(splitter.inputEndpointId, output.endpointId, {
        kind: "SPLITTER",
        label: `${splitter.name} · output ${output.number} · 1:${splitter.ratio}`,
        splitterRatio: splitter.ratio,
      });
    }
  }

  const endpointById = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
  // Every position of each id in the endpoints array (an id may repeat), so
  // reached endpoints can be listed in array order without scanning the array.
  const positionsById = new Map<string, number[]>();
  endpoints.forEach((endpoint, position) => {
    const positions = positionsById.get(endpoint.id);
    if (positions) positions.push(position);
    else positionsById.set(endpoint.id, [position]);
  });

  function trace(startEndpointId: string): ServiceTrace {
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

    const reached = queue
      .flatMap((id) => positionsById.get(id) ?? [])
      .sort((a, b) => a - b)
      .map((position) => endpoints[position]);
    const reachablePops = reached.filter(({ asset }) => asset?.type === "POP");
    const reachedBoxes = reached
      .filter(({ asset }) => asset && asset.type !== "CABLE")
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

  return { trace };
}

/** Trace one customer. To trace many, build a tracer once with createServiceTracer. */
export function traceCustomerToPop(
  endpoints: TraceEndpoint[],
  connections: TraceConnection[],
  splitters: TraceSplitter[],
  startEndpointId: string,
): ServiceTrace {
  return createServiceTracer(endpoints, connections, splitters).trace(startEndpointId);
}

/**
 * Lookup for a customer's end of a drop strand: the first endpoint (in array
 * order, as Array.find would return) with that customer and strand.
 */
export function indexCustomerDropEnds<T extends { customerId?: string | null; strandId: string }>(endpoints: T[]) {
  const byKey = new Map<string, T>();
  for (const endpoint of endpoints) {
    if (!endpoint.customerId) continue;
    const key = `${endpoint.customerId}\u0000${endpoint.strandId}`;
    if (!byKey.has(key)) byKey.set(key, endpoint);
  }
  return (customerId: string, strandId: string) => byKey.get(`${customerId}\u0000${strandId}`);
}
