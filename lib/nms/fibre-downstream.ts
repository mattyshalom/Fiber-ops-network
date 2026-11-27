/**
 * What a port at the PoP feeds (pure; unit-tested). docs/p7-nms.md §25.
 *
 * Starting from the strand end a port lights at the PoP, follow the recorded
 * fibre outward: along each strand to its other end, through commissioned
 * splices, and from a commissioned splitter's input to its outputs (never back
 * from an output to the input). Another PoP is a boundary: reaching it is
 * reported, not crossed. The result is everything downstream (cables, boxes,
 * splitters, customers) and where the records stop, so an incomplete record is
 * shown as such instead of being guessed past.
 */

export type DsEndpoint = {
  id: string; strandId: string; strandNumber: number; cableId: string; cableCode: string; cableName: string;
  asset: { id: string; code: string; name: string; type: string } | null;
  customerId: string | null;
};
export type DsConnection = { endpointAId: string; endpointBId: string; box: { id: string; code: string; name: string } | null };
export type DsSplitter = { id: string; name: string; ratio: number; box: { id: string; code: string; name: string } | null; inputEndpointId: string; outputs: Array<{ number: number; endpointId: string | null; customerId: string | null }> };
export type DsFatPort = { fat: { id: string; code: string; name: string }; number: number; customerId: string; strandId: string | null; dropStrandId: string | null };
export type DsGraph = { endpoints: DsEndpoint[]; connections: DsConnection[]; splitters: DsSplitter[]; fatPorts: DsFatPort[] };

export type DsCustomer = { customerId: string; via: string };
export type Downstream = {
  cables: Array<{ id: string; code: string; name: string; strands: number }>;
  boxes: Array<{ id: string; code: string; name: string; type: string }>;
  splitters: Array<{ id: string; name: string; ratio: number; box: string | null }>;
  customers: DsCustomer[];
  /** Strand ends the trace reached with nothing recorded beyond them. */
  stops: Array<{ label: string; ends: number }>;
  /** Other PoPs reached (the trace does not cross them). */
  pops: Array<{ id: string; code: string; name: string }>;
};

type Edge = { to: string; kind: "STRAND" | "SPLICE" | "SPLIT" };

export function buildDownstream(graph: DsGraph) {
  const byId = new Map(graph.endpoints.map((e) => [e.id, e]));
  const edges = new Map<string, Edge[]>();
  const add = (from: string, to: string, kind: Edge["kind"]) => { if (byId.has(from) && byId.has(to)) edges.set(from, [...(edges.get(from) ?? []), { to, kind }]); };
  const byStrand = new Map<string, string[]>();
  for (const e of graph.endpoints) byStrand.set(e.strandId, [...(byStrand.get(e.strandId) ?? []), e.id]);
  for (const ends of byStrand.values()) if (ends.length === 2) { add(ends[0], ends[1], "STRAND"); add(ends[1], ends[0], "STRAND"); }
  for (const c of graph.connections) { add(c.endpointAId, c.endpointBId, "SPLICE"); add(c.endpointBId, c.endpointAId, "SPLICE"); }
  const splitterByInput = new Map<string, DsSplitter>();
  const splitterOutput = new Map<string, { splitter: DsSplitter; number: number; customerId: string | null }>();
  for (const s of graph.splitters) {
    splitterByInput.set(s.inputEndpointId, s);
    for (const o of s.outputs) {
      if (!o.endpointId) continue; // port outputs are handled when the input is reached
      add(s.inputEndpointId, o.endpointId, "SPLIT"); splitterOutput.set(o.endpointId, { splitter: s, number: o.number, customerId: o.customerId });
    }
  }
  const portsByStrand = new Map<string, DsFatPort[]>();
  for (const p of graph.fatPorts) for (const s of [p.strandId, p.dropStrandId]) if (s) portsByStrand.set(s, [...(portsByStrand.get(s) ?? []), p]);
  const strandLabel = (e: DsEndpoint) => `${e.cableCode} · F${String(e.strandNumber).padStart(2, "0")}`;

  function from(startIds: string[]): Downstream {
    const seen = new Set<string>();
    const queue: string[] = [];
    for (const id of startIds) if (byId.has(id) && !seen.has(id)) { seen.add(id); queue.push(id); }
    const starts = new Set(queue);
    const startAssets = new Set(queue.map((id) => byId.get(id)!.asset?.id).filter(Boolean));
    const cables = new Map<string, { id: string; code: string; name: string; strands: Set<string> }>();
    const boxes = new Map<string, { id: string; code: string; name: string; type: string }>();
    const splitters = new Map<string, { id: string; name: string; ratio: number; box: string | null }>();
    const customers = new Map<string, string>();
    const stops = new Map<string, number>();
    const pops = new Map<string, { id: string; code: string; name: string }>();
    // Strands that already lead to a known customer: an undrawn drop beyond them is not a gap worth flagging.
    const servedStrands = new Set<string>();
    const addCustomer = (id: string | null, via: string, strandId?: string) => { if (!id) return; if (strandId) servedStrands.add(strandId); if (!customers.has(id)) customers.set(id, via); };

    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      const e = byId.get(id)!;
      // A PoP is a boundary: note another PoP, but do not cross it (or patch leads inside the start PoP).
      if (e.asset?.type === "POP" && !starts.has(id)) {
        if (!startAssets.has(e.asset.id)) pops.set(e.asset.id, { id: e.asset.id, code: e.asset.code, name: e.asset.name });
        continue;
      }
      const cable = cables.get(e.cableId) ?? { id: e.cableId, code: e.cableCode, name: e.cableName, strands: new Set<string>() };
      cable.strands.add(e.strandId); cables.set(e.cableId, cable);
      if (e.asset && e.asset.type !== "CABLE" && e.asset.type !== "POP") boxes.set(e.asset.id, e.asset);
      addCustomer(e.customerId, `${strandLabel(e)}${e.asset ? ` at ${e.asset.name}` : ""}`, e.strandId);
      const out = splitterOutput.get(id);
      if (out) addCustomer(out.customerId, `${out.splitter.name} output ${out.number}${out.splitter.box ? ` at ${out.splitter.box.name}` : ""}`, e.strandId);
      const split = splitterByInput.get(id);
      if (split) {
        splitters.set(split.id, { id: split.id, name: split.name, ratio: split.ratio, box: split.box?.name ?? null });
        // Customers plugged straight into the splitter's ports.
        for (const o of split.outputs) if (!o.endpointId) addCustomer(o.customerId, `${split.name} port ${o.number}${split.box ? ` at ${split.box.name}` : ""}`, e.strandId);
      }
      for (const p of portsByStrand.get(e.strandId) ?? []) addCustomer(p.customerId, `${p.fat.name} port ${p.number}`);

      const next = (edges.get(id) ?? []).filter((x) => !seen.has(x.to));
      // A strand end with no splice, splitter or customer beyond it: the records stop here.
      const onward = (edges.get(id) ?? []).some((x) => x.kind !== "STRAND") || splitterByInput.has(id);
      const endsHere = !onward && !servedStrands.has(e.strandId) && !(portsByStrand.get(e.strandId)?.length) && !starts.has(id)
        && (edges.get(id) ?? []).every((x) => x.kind === "STRAND" && seen.has(x.to));
      if (endsHere) { const label = e.asset ? `${e.asset.name} (${e.asset.code})` : `${strandLabel(e)}, far end not placed`; stops.set(label, (stops.get(label) ?? 0) + 1); }
      for (const x of next) { seen.add(x.to); queue.push(x.to); }
    }
    return {
      cables: [...cables.values()].map((c) => ({ id: c.id, code: c.code, name: c.name, strands: c.strands.size })),
      boxes: [...boxes.values()],
      splitters: [...splitters.values()],
      customers: [...customers.entries()].map(([customerId, via]) => ({ customerId, via })),
      stops: [...stops.entries()].map(([label, ends]) => ({ label, ends })),
      pops: [...pops.values()],
    };
  }
  return { from, endpoint: (id: string) => byId.get(id) ?? null, strandLabel };
}
