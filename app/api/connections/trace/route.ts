import { ConnectionStatus, SplitterStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { traceCustomerToPop, traceFiberComponent, type ServiceTraceStep } from "@/lib/fiber-graph";
import { loadOrgFiberEndpoints } from "@/lib/fiber-graph-load";
import { calculateOpticalBudget, parseOpticalBudgetConfig } from "@/lib/optical-budget";
import { prisma } from "@/lib/prisma";
import { buildBudgetPath, routeCableIds } from "@/lib/service-trace";

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const search = new URL(request.url).searchParams;
  const endpointId = search.get("endpointId");
  const portId = search.get("portId");
  if (!endpointId && !portId) return NextResponse.json({ error: "endpointId or portId is required." }, { status: 400 });

  if (portId) {
    if (!/^[0-9a-f-]{36}$/i.test(portId)) return NextResponse.json({ error: "Port not found." }, { status: 404 });
    const port = await prisma.fatPort.findFirst({
      where: { id: portId, organizationId: session.organizationId },
      include: {
        customer: { select: { id: true, accountRef: true, name: true } },
        fat: { select: { id: true, code: true, name: true } },
      },
    });
    if (!port || !port.customer) return NextResponse.json({ error: "This port has no assigned customer." }, { status: 404 });
    if (!port.dropStrandId) {
      return NextResponse.json({
        status: "INCOMPLETE",
        customer: port.customer,
        port: { number: port.number, fat: port.fat },
        route: [],
        reachedBoxes: [port.fat],
        reachablePops: [],
        note: "No customer drop cable is assigned to this FAT port.",
      });
    }
    const customerEndpoint = await prisma.fiberEndpoint.findFirst({
      where: { organizationId: session.organizationId, customerId: port.customerId, strandId: port.dropStrandId },
      select: { id: true },
    });
    if (!customerEndpoint) {
      return NextResponse.json({
        status: "INCOMPLETE",
        customer: port.customer,
        port: { number: port.number, fat: port.fat },
        route: [],
        reachedBoxes: [port.fat],
        reachablePops: [],
        note: "The selected drop cable does not have a customer-side endpoint recorded.",
      });
    }
    const [endpoints, connections, splitters] = await Promise.all([
      loadOrgFiberEndpoints(session.organizationId),
      prisma.fiberConnection.findMany({
        where: { organizationId: session.organizationId, status: ConnectionStatus.COMMISSIONED },
        select: { endpointAId: true, endpointBId: true, status: true, asset: { select: { code: true, name: true } } },
      }),
      prisma.opticalSplitter.findMany({
        where: { organizationId: session.organizationId, status: SplitterStatus.COMMISSIONED },
        select: { name: true, ratio: true, status: true, inputEndpointId: true, outputs: { select: { number: true, endpointId: true } } },
      }),
    ]);
    const trace = traceCustomerToPop(
      endpoints,
      connections.map((connection) => ({
        endpointAId: connection.endpointAId,
        endpointBId: connection.endpointBId,
        status: connection.status,
        box: connection.asset,
      })),
      splitters,
      customerEndpoint.id,
    );
    const opticalBudget = await buildTraceOpticalBudget(trace.route, session.organizationId, trace.status);
    return NextResponse.json({
      ...trace,
      customer: port.customer,
      port: { number: port.number, fat: port.fat },
      opticalBudget,
      note: trace.status === "CONNECTED"
        ? "Trace follows recorded cable strands, commissioned splices and commissioned splitters to the PoP."
        : trace.status === "AMBIGUOUS"
          ? "The recorded network reaches more than one PoP. Review the route and topology for unintended branches."
          : "No commissioned path to a PoP was found. Check for missing strand ends, splices, splitter assignments or uncommissioned records.",
    });
  }

  if (!endpointId) return NextResponse.json({ error: "endpointId or portId is required." }, { status: 400 });
  if (!/^[0-9a-f-]{36}$/i.test(endpointId)) return NextResponse.json({ error: "Endpoint not found in this organization." }, { status: 404 });
  const [endpoints, connections] = await Promise.all([
    loadOrgFiberEndpoints(session.organizationId),
    prisma.fiberConnection.findMany({
      where: { organizationId: session.organizationId, status: ConnectionStatus.COMMISSIONED },
      select: { endpointAId: true, endpointBId: true, status: true },
    }),
  ]);
  const start = endpoints.find((endpoint) => endpoint.id === endpointId);
  if (!start) return NextResponse.json({ error: "Endpoint not found in this organization." }, { status: 404 });

  const trace = traceFiberComponent(
    endpoints,
    connections.map((connection) => ({
      endpointAId: connection.endpointAId,
      endpointBId: connection.endpointBId,
      status: connection.status,
    })),
    endpointId,
  );
  const reached = trace.reached;
  const disconnectedEnds = trace.disconnectedEnds;
  const reachedIds = new Set(reached.map(({ id }) => id));
  const cables = Array.from(new Map(
    endpoints.filter(({ id }) => reachedIds.has(id)).map(({ cableId, cableCode, cableName }) => [cableId, { code: cableCode, name: cableName }]),
  ).values());

  return NextResponse.json({
    status: disconnectedEnds.length ? "INCOMPLETE" : "CONNECTED",
    note: "Endpoint trace follows cable strands and commissioned splices only. For customer paths through splitters, trace the assigned FAT port.",
    cables,
    strands: Array.from(new Map(reached.map(({ strandId, strandNumber, cableCode }) => [strandId, {
      id: strandId,
      number: strandNumber,
      cable: cableCode,
    }])).values()),
    disconnectedEnds: disconnectedEnds.map(({ id, end, cableCode, strandNumber }) => ({ id, end, cable: cableCode, strandNumber })),
  });
}

async function buildTraceOpticalBudget(route: ServiceTraceStep[], organizationId: string, traceStatus: string) {
  const cableIds = routeCableIds(route);
  const [cables, organization] = await Promise.all([
    cableIds.length
      ? prisma.asset.findMany({
        where: { organizationId, id: { in: cableIds } },
        select: { id: true, geometry: true, properties: true },
      })
      : Promise.resolve([]),
    prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } }),
  ]);
  const cableById = new Map(cables.map((cable) => [cable.id, cable]));
  const path = buildBudgetPath(route, cableById);
  const settings = organization?.settings as Record<string, unknown> | null;
  const config = parseOpticalBudgetConfig(settings?.opticalBudget);
  const downstream = calculateOpticalBudget(path, config, "DOWNSTREAM");
  const upstream = calculateOpticalBudget(path, config, "UPSTREAM");
  if (traceStatus !== "CONNECTED") {
    const note = "The trace is incomplete — the estimate covers only the documented portion of the path.";
    downstream.assumptions.push(note);
    upstream.assumptions.push(note);
  }
  return { downstream, upstream };
}
