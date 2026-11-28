import { ConnectionStatus, SplitterStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { flags } from "@/lib/feature-flags";
import { hasModule } from "@/lib/modules";
import { createServiceTracer, indexCustomerDropEnds } from "@/lib/fiber-graph";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const organizationId = session.organizationId;
  const showRisk = flags.p5SlaForecastJob && (await hasModule(organizationId, "insights"));

  const customers = await prisma.customer.findMany({
    where: { organizationId, latitude: { not: null }, longitude: { not: null } },
    select: {
      id: true, accountRef: true, name: true, address: true, status: true, latitude: true, longitude: true, slaRiskScore: true,
      ports: { select: { number: true, dropStrandId: true, fat: { select: { id: true, code: true, name: true, type: true } } }, take: 1 },
      // A customer on a splitter port in a FAT/FDT (Box records): served by that box.
      splitterOutputs: {
        where: { endpointId: null, splitter: { status: { not: SplitterStatus.RETIRED } } },
        select: { number: true, splitter: { select: { name: true, status: true, inputEndpointId: true, box: { select: { id: true, code: true, name: true, type: true } } } } },
        take: 1,
      },
    },
    orderBy: { name: "asc" },
    take: 2000,
  });
  if (!customers.length) return NextResponse.json([]);

  const [endpoints, connections, splitters] = await Promise.all([
    prisma.fiberEndpoint.findMany({
      where: { organizationId },
      include: {
        strand: { include: { cable: { select: { id: true, code: true } } } },
        asset: { select: { id: true, code: true, name: true, type: true } },
      },
    }),
    prisma.fiberConnection.findMany({
      where: { organizationId, status: ConnectionStatus.COMMISSIONED },
      include: { asset: { select: { code: true, name: true } } },
    }),
    prisma.opticalSplitter.findMany({
      where: { organizationId, status: SplitterStatus.COMMISSIONED },
      select: { name: true, ratio: true, status: true, inputEndpointId: true, outputs: { select: { number: true, endpointId: true } } },
    }),
  ]);
  const traceEndpoints = endpoints.map(({ id, strandId, end, strand, asset, customerId }) => ({
    id, strandId, end, cableCode: strand.cable.code, strandNumber: strand.number, cableId: strand.cable.id, asset, customerId,
  }));
  const traceConnections = connections.map((connection) => ({
    endpointAId: connection.endpointAId,
    endpointBId: connection.endpointBId,
    status: connection.status,
    box: connection.asset,
  }));
  // Graph built once and reused for every customer (docs/performance-baseline.md).
  const tracer = createServiceTracer(traceEndpoints, traceConnections, splitters);
  const findDropEnd = indexCustomerDropEnds(traceEndpoints);

  return NextResponse.json(customers.map((customer) => {
    const port = customer.ports[0];
    const splitterPort = port ? undefined : customer.splitterOutputs[0];
    const base = {
      id: customer.id,
      accountRef: customer.accountRef,
      name: customer.name,
      address: customer.address,
      customerStatus: customer.status,
      latitude: customer.latitude,
      longitude: customer.longitude,
      fat: port?.fat ?? splitterPort?.splitter.box ?? null,
      portNumber: port?.number ?? splitterPort?.number ?? null,
      splitter: splitterPort ? splitterPort.splitter.name : null,
      // Stored by the P5 SLA forecast job; withheld while that feature is off.
      slaRiskScore: showRisk ? customer.slaRiskScore : null,
    };
    if (splitterPort) {
      const box = splitterPort.splitter.box;
      // Trace back to the PoP from the core feeding the splitter (only a commissioned splitter is in service).
      if (splitterPort.splitter.status !== SplitterStatus.COMMISSIONED) return { ...base, status: "INCOMPLETE", chain: [box] };
      const trace = tracer.trace(splitterPort.splitter.inputEndpointId);
      const chain = trace.pathBoxes[0]?.id === box.id ? trace.pathBoxes : [box, ...trace.pathBoxes];
      return { ...base, status: trace.status, chain };
    }
    if (!port) return { ...base, status: "UNASSIGNED", chain: [] };
    const start = port.dropStrandId ? findDropEnd(customer.id, port.dropStrandId) : undefined;
    if (!start) return { ...base, status: "INCOMPLETE", chain: [port.fat] };
    const trace = tracer.trace(start.id);
    const chain = trace.pathBoxes[0]?.id === port.fat.id ? trace.pathBoxes : [port.fat, ...trace.pathBoxes];
    return { ...base, status: trace.status, chain };
  }));
}
