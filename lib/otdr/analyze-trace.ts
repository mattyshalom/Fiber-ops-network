import { ConnectionStatus, Prisma, SplitterStatus } from "@prisma/client";
import { AUDIT } from "@/lib/audit-events";
import { createServiceTracer, indexCustomerDropEnds, type TraceEndpoint } from "@/lib/fiber-graph";
import { classifyCustomers, describeLocation, findFaults, locateDistance, type AttentionFinding, type CustomerRoute, type EventLocation, type FaultFinding } from "@/lib/otdr/analysis";
import { buildFiberPath, type FiberPath, type PathCable, type PathEndpoint } from "@/lib/otdr/path";
import type { OtdrEvent, ParsedOtdrTrace } from "@/lib/otdr/types";
import { prisma } from "@/lib/prisma";
import { cableLength } from "@/lib/service-trace";
import { enqueueWebhookEvent } from "@/lib/webhooks/emit";

/**
 * Analyse an uploaded OTDR trace against the organization's fiber records and
 * store it. All reads and writes are scoped to `organizationId`.
 */

type Customer = CustomerRoute["customer"];
export type LocatedEvent = OtdrEvent & { location: EventLocation; described: string };
export type AnalysedFault = FaultFinding & { location: EventLocation; described: string; affected: Customer[]; atRisk: Customer[] };
export type AnalysedAttention = AttentionFinding & { location: EventLocation; described: string };

export type OtdrAnalysis = {
  launch: { endpointId: string; label: string; box: { id: string; code: string; name: string } | null };
  path: {
    documentedLengthM: number;
    stop: FiberPath["stop"];
    segments: Array<{ cableCode: string; strandNumber: number; startM: number; lengthM: number | null; lengthBasis: string; from: string | null; to: string | null; viaSplitter: string | null }>;
  };
  events: LocatedEvent[];
  faults: AnalysedFault[];
  /** Losses above the splice/connector limit but below fault level. Absent on traces analysed before it existed. */
  attention: AnalysedAttention[];
  warnings: string[];
};

export class LaunchPointError extends Error {}

export async function analyzeOtdrTrace(organizationId: string, launchEndpointId: string, trace: ParsedOtdrTrace): Promise<OtdrAnalysis> {
  const [endpoints, connections, splitters, cables] = await Promise.all([
    prisma.fiberEndpoint.findMany({
      where: { organizationId },
      select: {
        id: true, strandId: true, end: true, customerId: true,
        strand: { select: { number: true, cable: { select: { id: true, code: true } } } },
        asset: { select: { id: true, code: true, name: true, type: true, geometry: true } },
      },
    }),
    prisma.fiberConnection.findMany({
      where: { organizationId, status: ConnectionStatus.COMMISSIONED },
      select: { endpointAId: true, endpointBId: true, status: true, asset: { select: { code: true, name: true } } },
    }),
    prisma.opticalSplitter.findMany({
      where: { organizationId, status: SplitterStatus.COMMISSIONED },
      select: { name: true, ratio: true, status: true, inputEndpointId: true, outputs: { select: { number: true, endpointId: true } } },
    }),
    prisma.asset.findMany({ where: { organizationId, type: "CABLE" }, select: { id: true, code: true, geometry: true, properties: true } }),
  ]);

  const launch = endpoints.find((e) => e.id === launchEndpointId);
  if (!launch) throw new LaunchPointError("The launch strand end was not found in this organization.");

  const pathEndpoints: PathEndpoint[] = endpoints.map((e) => ({
    id: e.id, strandId: e.strandId, end: e.end, cableId: e.strand.cable.id, cableCode: e.strand.cable.code, strandNumber: e.strand.number,
    box: e.asset ? { id: e.asset.id, code: e.asset.code, name: e.asset.name, point: pointOf(e.asset.geometry) } : null,
  }));
  const pathCables: PathCable[] = cables.map((c) => {
    const { lengthMeters, lengthBasis } = cableLength(c);
    return { id: c.id, code: c.code, line: lineOf(c.geometry), lengthM: lengthMeters, lengthBasis };
  });
  const path = buildFiberPath(launchEndpointId, pathEndpoints, connections, splitters, pathCables);

  const events: LocatedEvent[] = trace.events.map((event) => {
    const location = locateDistance(path, event.distanceM);
    return { ...event, location, described: describeLocation(location) };
  });
  const expectedEndM = path.stop.reason === "END_OF_RECORDS" ? path.documentedLengthM : null;
  const detection = findFaults(trace.events, expectedEndM);

  // Service routes for every active customer on a FAT drop, to judge impact.
  // Only needed when a fault was placed on the network; most traces have none.
  const routes: CustomerRoute[] = [];
  if (detection.faults.some((finding) => events[finding.eventIndex].location.status === "LOCATED")) {
    const customers = await prisma.customer.findMany({
      where: { organizationId, status: "ACTIVE" },
      select: { id: true, accountRef: true, name: true, ports: { select: { dropStrandId: true } } },
    });
    const traceEndpoints: TraceEndpoint[] = endpoints.map((e) => ({
      id: e.id, strandId: e.strandId, end: e.end, cableCode: e.strand.cable.code, strandNumber: e.strand.number, cableId: e.strand.cable.id,
      asset: e.asset ? { id: e.asset.id, code: e.asset.code, name: e.asset.name, type: e.asset.type } : null, customerId: e.customerId,
    }));
    const traceConnections = connections.map((c) => ({ endpointAId: c.endpointAId, endpointBId: c.endpointBId, status: c.status, box: c.asset }));
    // Graph built once and reused for every customer (docs/performance-baseline.md).
    const tracer = createServiceTracer(traceEndpoints, traceConnections, splitters);
    const findDropEnd = indexCustomerDropEnds(traceEndpoints);
    for (const customer of customers) {
      for (const port of customer.ports) {
        const start = port.dropStrandId ? findDropEnd(customer.id, port.dropStrandId) : undefined;
        if (start) routes.push({ customer: { id: customer.id, accountRef: customer.accountRef, name: customer.name }, route: tracer.trace(start.id).route });
      }
    }
  }

  const faults: AnalysedFault[] = detection.faults.map((finding) => {
    const { location, described } = events[finding.eventIndex];
    const impact = location.status === "LOCATED" ? classifyCustomers(location, routes) : { affected: [], atRisk: [] };
    return { ...finding, location, described, ...dedupe(impact) };
  });

  const warnings = [...trace.warnings, ...detection.warnings];
  if (path.stop.reason !== "END_OF_RECORDS") warnings.push(`Documented path stops after ${path.documentedLengthM} m: ${path.stop.detail}`);

  return {
    launch: {
      endpointId: launch.id,
      label: `${launch.strand.cable.code} F${String(launch.strand.number).padStart(2, "0")} end ${launch.end}`,
      box: launch.asset ? { id: launch.asset.id, code: launch.asset.code, name: launch.asset.name } : null,
    },
    path: {
      documentedLengthM: path.documentedLengthM,
      stop: path.stop,
      segments: path.segments.map((s) => ({
        cableCode: s.cableCode, strandNumber: s.strandNumber, startM: s.startM, lengthM: s.lengthM, lengthBasis: s.lengthBasis,
        from: s.entryBox?.name ?? null, to: s.exitBox?.name ?? null, viaSplitter: s.viaSplitter ? `${s.viaSplitter.name} (1:${s.viaSplitter.ratio})` : null,
      })),
    },
    events,
    faults,
    attention: detection.attention.map((finding) => ({ ...finding, location: events[finding.eventIndex].location, described: events[finding.eventIndex].described })),
    warnings,
  };
}

/** Persist a trace, its faults and an audit event in one transaction. */
export async function saveOtdrTrace(input: {
  organizationId: string;
  actorId: string;
  fileName: string;
  rawContent: Buffer;
  trace: ParsedOtdrTrace;
  launchEndpointId: string;
  analysis: OtdrAnalysis;
}) {
  const { organizationId, actorId, fileName, rawContent, trace, launchEndpointId, analysis } = input;
  return prisma.$transaction(async (tx) => {
    const saved = await tx.otdrTrace.create({
      data: {
        organizationId,
        uploadedById: actorId,
        fileName,
        format: trace.format,
        launchEndpointId,
        wavelengthNm: trace.wavelengthNm,
        rawContent: new Uint8Array(rawContent),
        events: trace.events as unknown as Prisma.InputJsonArray,
        analysis: analysis as unknown as Prisma.InputJsonObject,
        faultCount: analysis.faults.length,
      },
    });
    for (const fault of analysis.faults) {
      const event = trace.events[fault.eventIndex];
      const located = fault.location.status === "LOCATED" ? fault.location : null;
      await tx.otdrFault.create({
        data: {
          organizationId,
          traceId: saved.id,
          eventIndex: fault.eventIndex,
          reason: fault.reason,
          detail: fault.detail,
          distanceKm: event.distanceM / 1000,
          lossDb: event.lossDb ?? 0,
          eventType: event.type,
          cableId: located?.cableId ?? null,
          strandId: located?.strandId ?? null,
          location: fault.described,
          geometry: located?.point ? { type: "Point", coordinates: located.point } : Prisma.JsonNull,
          affectedCustomers: fault.affected.length,
          atRiskCustomers: fault.atRisk.length,
        },
      });
    }
    if (analysis.faults.length) {
      const savedFaults = await tx.otdrFault.findMany({ where: { traceId: saved.id }, orderBy: { eventIndex: "asc" }, select: { id: true, eventIndex: true } });
      const faultIds = new Map(savedFaults.map((f) => [f.eventIndex, f.id]));
      await enqueueWebhookEvent(tx, organizationId, "otdr.faultDetected", {
        traceId: saved.id,
        fileName,
        launch: analysis.launch.label,
        faultCount: analysis.faults.length,
        affectedCustomers: new Set(analysis.faults.flatMap((f) => f.affected.map((c) => c.id))).size,
        faults: analysis.faults.map((f) => ({
          faultId: faultIds.get(f.eventIndex) ?? null,
          reason: f.reason,
          location: f.described,
          distanceM: trace.events[f.eventIndex].distanceM,
          geometry: f.location.status === "LOCATED" && f.location.point ? { type: "Point", coordinates: f.location.point } : null,
          affected: f.affected.map((c) => c.accountRef),
          atRisk: f.atRisk.map((c) => c.accountRef),
        })),
      });
    }
    await tx.auditEvent.create({
      data: {
        organizationId,
        actorId,
        action: AUDIT.OTDR_TRACE_ANALYZED,
        entityType: "OtdrTrace",
        entityId: saved.id,
        details: {
          label: `${fileName} · ${analysis.faults.length} fault(s)`,
          fileName,
          launch: analysis.launch.label,
          events: trace.events.length,
          faults: analysis.faults.length,
          needsAttention: analysis.attention.length,
          affectedCustomers: new Set(analysis.faults.flatMap((f) => f.affected.map((c) => c.id))).size,
        },
      },
    });
    return saved;
  });
}

function dedupe(impact: { affected: Customer[]; atRisk: Customer[] }) {
  const unique = (list: Customer[]) => Array.from(new Map(list.map((c) => [c.id, c])).values());
  const affected = unique(impact.affected);
  const affectedIds = new Set(affected.map((c) => c.id));
  return { affected, atRisk: unique(impact.atRisk).filter((c) => !affectedIds.has(c.id)) };
}

function pointOf(geometry: Prisma.JsonValue): [number, number] | null {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  return g?.type === "Point" && Array.isArray(g.coordinates) && typeof g.coordinates[0] === "number" && typeof g.coordinates[1] === "number"
    ? [g.coordinates[0], g.coordinates[1]]
    : null;
}

function lineOf(geometry: Prisma.JsonValue): [number, number][] | null {
  const g = geometry as { type?: string; coordinates?: unknown } | null;
  return g?.type === "LineString" && Array.isArray(g.coordinates) && g.coordinates.length >= 2 ? (g.coordinates as [number, number][]) : null;
}
