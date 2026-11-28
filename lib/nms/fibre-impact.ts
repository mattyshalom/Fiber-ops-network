import { ConnectionStatus, SplitterStatus } from "@prisma/client";
import { loadOrgFiberEndpoints } from "@/lib/fiber-graph-load";
import { buildDownstream, type Downstream, type DsGraph } from "@/lib/nms/fibre-downstream";
import { prisma } from "@/lib/prisma";

/**
 * Fibre correlation (docs/p7-nms.md §25): what a port, or a whole device, feeds
 * on the fibre network, from the records the app already keeps. A port is
 * linked to the strand end it lights at its PoP (NmsInterface.fiberEndpointId);
 * customers linked to a port directly (§23) count as affected too.
 */

export async function loadFibreGraph(organizationId: string): Promise<DsGraph> {
  const [endpoints, connections, splitters, fatPorts] = await Promise.all([
    loadOrgFiberEndpoints(organizationId),
    prisma.fiberConnection.findMany({
      where: { organizationId, status: ConnectionStatus.COMMISSIONED },
      select: { endpointAId: true, endpointBId: true, asset: { select: { id: true, code: true, name: true } } },
    }),
    prisma.opticalSplitter.findMany({
      where: { organizationId, status: SplitterStatus.COMMISSIONED },
      select: { id: true, name: true, ratio: true, inputEndpointId: true, box: { select: { id: true, code: true, name: true } }, outputs: { select: { number: true, endpointId: true, customerId: true } } },
    }),
    prisma.fatPort.findMany({
      where: { organizationId, customerId: { not: null } },
      select: { number: true, customerId: true, strandId: true, dropStrandId: true, fat: { select: { id: true, code: true, name: true } } },
    }),
  ]);
  return {
    endpoints: endpoints.map((e) => ({ id: e.id, strandId: e.strandId, strandNumber: e.strandNumber, cableId: e.cableId, cableCode: e.cableCode, cableName: e.cableName, asset: e.asset ?? null, customerId: e.customerId ?? null })),
    connections: connections.map((c) => ({ endpointAId: c.endpointAId, endpointBId: c.endpointBId, box: c.asset })),
    splitters: splitters.map((s) => ({ id: s.id, name: s.name, ratio: s.ratio, box: s.box, inputEndpointId: s.inputEndpointId, outputs: s.outputs })),
    fatPorts: fatPorts.map((p) => ({ fat: p.fat, number: p.number, customerId: p.customerId!, strandId: p.strandId, dropStrandId: p.dropStrandId })),
  };
}

export type FibreLink = { interfaceId: string; interfaceName: string; endpointId: string; strand: string; cableName: string; farEnd: string | null };
export type ImpactCustomer = { id: string; accountRef: string; name: string; status: string; via: string };
export type FibreImpact = Omit<Downstream, "customers"> & {
  links: FibreLink[];
  customers: ImpactCustomer[];
  /** Ports in scope with no fibre linked (the impact may be larger). */
  unlinkedPorts: number;
};

/** The impact of the given ports (one port, or every port of a device). */
export type ImpactPort = { id: string; name: string; fiberEndpointId: string | null; customerId: string | null; extraFibres?: Array<{ endpointId: string }> };

/** Every strand end a port lights: its main link and the extra ones (a PoP splitter feeding several ODF ports). */
const endsOf = (p: ImpactPort) => [...(p.fiberEndpointId ? [p.fiberEndpointId] : []), ...(p.extraFibres ?? []).map((f) => f.endpointId)];

export async function fibreImpact(organizationId: string, ports: ImpactPort[], graph?: DsGraph): Promise<FibreImpact> {
  const linked = ports.filter((p) => endsOf(p).length);
  const g = linked.length ? graph ?? await loadFibreGraph(organizationId) : { endpoints: [], connections: [], splitters: [], fatPorts: [] };
  const ds = buildDownstream(g);
  const down = ds.from(linked.flatMap(endsOf));
  // The far end of each linked strand: where the port's fibre goes first.
  const links: FibreLink[] = linked.flatMap((p) => endsOf(p).map((endpointId) => ({ p, endpointId }))).map(({ p, endpointId }) => {
    const e = ds.endpoint(endpointId);
    const far = e ? g.endpoints.find((x) => x.strandId === e.strandId && x.id !== e.id) : null;
    return { interfaceId: p.id, interfaceName: p.name, endpointId, strand: e ? ds.strandLabel(e) : "Strand removed", cableName: e?.cableName ?? "", farEnd: far?.asset ? `${far.asset.name} (${far.asset.code})` : null };
  });
  const via = new Map(down.customers.map((c) => [c.customerId, c.via]));
  for (const p of ports) if (p.customerId && !via.has(p.customerId)) via.set(p.customerId, `Linked to port ${p.name}`);
  const rows = via.size ? await prisma.customer.findMany({ where: { organizationId, id: { in: [...via.keys()] } }, select: { id: true, accountRef: true, name: true, status: true } }) : [];
  return {
    ...down,
    links,
    customers: rows.map((c) => ({ ...c, via: via.get(c.id)! })).sort((a, b) => a.name.localeCompare(b.name)),
    unlinkedPorts: ports.length - linked.length,
  };
}

/**
 * Strand ends at the device's site that a port can be linked to: on the PoP itself or on equipment
 * placed in it (an ODF, linked to the PoP from POP management), where feeder cables usually terminate.
 */
export async function linkCandidates(organizationId: string, siteAssetId: string) {
  const inPop = await prisma.asset.findMany({
    where: { organizationId, OR: [{ properties: { path: ["popId"], equals: siteAssetId } }, { properties: { path: ["pop", "parentPopId"], equals: siteAssetId } }] },
    select: { id: true },
  });
  const ends = await prisma.fiberEndpoint.findMany({
    where: { organizationId, assetId: { in: [siteAssetId, ...inPop.map((a) => a.id)] } },
    select: {
      id: true,
      asset: { select: { code: true, type: true } },
      strand: { select: { id: true, number: true, cable: { select: { code: true, name: true } }, endpoints: { select: { id: true, asset: { select: { code: true, name: true } } } } } },
      nmsInterface: { select: { id: true, name: true, device: { select: { name: true } } } },
      extraPortFibre: { select: { interface: { select: { id: true, name: true, device: { select: { name: true } } } } } },
    },
  });
  return ends.map((e) => {
    const far = e.strand.endpoints.find((x) => x.id !== e.id);
    return {
      id: e.id,
      strand: `${e.strand.cable.code} · F${String(e.strand.number).padStart(2, "0")}${e.asset?.type === "ODF" ? ` (${e.asset.code})` : ""}`,
      cableName: e.strand.cable.name,
      farEnd: far?.asset ? `${far.asset.name} (${far.asset.code})` : null,
      linkedTo: (() => { const i = e.nmsInterface ?? e.extraPortFibre?.interface; return i ? `${i.device.name} · ${i.name}` : null; })(),
      linkedInterfaceId: e.nmsInterface?.id ?? e.extraPortFibre?.interface.id ?? null,
    };
  }).sort((a, b) => a.strand.localeCompare(b.strand, undefined, { numeric: true }));
}
