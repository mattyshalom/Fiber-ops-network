import { ConnectionStatus, Prisma, TerminationType } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const terminationTypes = Object.values(TerminationType);
const connectionSchema = z.object({
  endpointAId: z.uuid(),
  endpointBId: z.uuid(),
  assetId: z.uuid().nullable().optional(),
  terminationA: z.enum(terminationTypes).nullable().optional(),
  terminationB: z.enum(terminationTypes).nullable().optional(),
});

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role)) return forbidden();
  const parsed = connectionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || parsed.data.endpointAId === parsed.data.endpointBId) {
    return NextResponse.json({ error: "Choose two different strand endpoints." }, { status: 400 });
  }
  const { endpointAId, endpointBId, assetId = null, terminationA, terminationB } = parsed.data;

  try {
    const created = await prisma.$transaction(async (tx) => {
      const box = assetId ? await tx.asset.findFirst({
        where: { id: assetId, organizationId: session.organizationId, type: { not: "CABLE" } },
        select: { id: true, code: true, name: true },
      }) : null;
      if (assetId && !box) {
        throw new Error("BOX_NOT_FOUND");
      }
      const endpoints = await tx.fiberEndpoint.findMany({
        where: { id: { in: [endpointAId, endpointBId] }, organizationId: session.organizationId },
        include: { strand: { include: { cable: { select: { code: true } } } } },
      });
      if (endpoints.length !== 2) throw new Error("ENDPOINT_NOT_FOUND");
      const endpointA = endpoints.find((endpoint) => endpoint.id === endpointAId)!;
      const endpointB = endpoints.find((endpoint) => endpoint.id === endpointBId)!;
      if (endpointA.strandId === endpointB.strandId) throw new Error("SAME_STRAND");
      if (endpoints.some((endpoint) => endpoint.customerId)) throw new Error("CUSTOMER_ENDPOINT");

      const existing = await tx.fiberConnectionEndpoint.findFirst({
        where: { organizationId: session.organizationId, endpointId: { in: [endpointAId, endpointBId] } },
      });
      if (existing) throw new Error("ENDPOINT_OCCUPIED");

      const connection = await tx.fiberConnection.create({
        data: {
          organizationId: session.organizationId,
          endpointAId,
          endpointBId,
          assetId,
          status: ConnectionStatus.PROPOSED,
        },
      });
      if (terminationA !== undefined) {
        await tx.fiberEndpoint.update({ where: { id: endpointAId }, data: { terminationType: terminationA } });
      }
      if (terminationB !== undefined) {
        await tx.fiberEndpoint.update({ where: { id: endpointBId }, data: { terminationType: terminationB } });
      }
      await tx.fiberConnectionEndpoint.createMany({
        data: [
          { organizationId: session.organizationId, connectionId: connection.id, endpointId: endpointAId, side: "A" },
          { organizationId: session.organizationId, connectionId: connection.id, endpointId: endpointBId, side: "B" },
        ],
      });
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "SPLICE_PROPOSED",
          entityType: "FiberConnection",
          entityId: connection.id,
          details: {
            label: `${endpointLabel(endpointA)} ↔ ${endpointLabel(endpointB)}`,
            searchText: `${endpointLabel(endpointA)} ${endpointLabel(endpointB)} ${box?.code ?? ""} ${box?.name ?? ""} ${terminationA ?? ""} ${terminationB ?? ""}`,
            changes: {
              status: { from: "—", to: "PROPOSED" },
              spliceLocation: { from: "—", to: box ? `${box.code} · ${box.name}` : "Not recorded" },
              ...(terminationA !== undefined ? { endAEquipment: { from: endpointA.terminationType ?? "Not recorded", to: terminationA ?? "Not recorded" } } : {}),
              ...(terminationB !== undefined ? { endBEquipment: { from: endpointB.terminationType ?? "Not recorded", to: terminationB ?? "Not recorded" } } : {}),
            },
            endpointAId,
            endpointBId,
            assetId,
            terminationA,
            terminationB,
          },
        },
      });
      return connection;
    });
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "BOX_NOT_FOUND") return NextResponse.json({ error: "Splice location not found in this organization." }, { status: 404 });
      if (error.message === "ENDPOINT_NOT_FOUND") return NextResponse.json({ error: "One or both endpoints are not in this organization." }, { status: 404 });
      if (error.message === "SAME_STRAND") return NextResponse.json({ error: "A strand cannot be spliced to itself." }, { status: 400 });
      if (error.message === "CUSTOMER_ENDPOINT") return NextResponse.json({ error: "A customer-side drop endpoint cannot be spliced to another strand." }, { status: 400 });
      if (error.message === "ENDPOINT_OCCUPIED") return NextResponse.json({ error: "An endpoint already has a connection. Resolve it before proposing another." }, { status: 409 });
    }

    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "An endpoint was connected by another operation. Refresh and try again." }, { status: 409 });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      return NextResponse.json({ error: "A concurrent connection change was detected. Refresh and try again." }, { status: 409 });
    }
    throw error;
  }
}

function endpointLabel(endpoint: { strand: { cable: { code: string }; number: number }; end: string }) {
  return `${endpoint.strand.cable.code} · F${String(endpoint.strand.number).padStart(2, "0")} · end ${endpoint.end}`;
}
