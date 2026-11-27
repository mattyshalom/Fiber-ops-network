import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const splitterSchema = z.object({
  boxId: z.uuid(),
  name: z.string().trim().min(1).max(80),
  ratio: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16), z.literal(32), z.literal(64)]),
  /** PLC (planar) or FBT (fused). */
  kind: z.enum(["PLC", "FBT"]).default("PLC"),
  connector: z.enum(["SC/APC", "SC/UPC", "LC/APC", "LC/UPC"]).nullable().optional(),
  inputEndpointId: z.uuid(),
  /** Outgoing cores fed by outputs 1, 2, …; every other output is a port (a customer drop plugs in). */
  outputEndpointIds: z.array(z.uuid()).max(64).default([]),
}).refine(({ inputEndpointId, outputEndpointIds }) => !outputEndpointIds.includes(inputEndpointId), "The input and outputs must be different strand ends.")
  .refine(({ outputEndpointIds }) => new Set(outputEndpointIds).size === outputEndpointIds.length, "A strand end cannot be assigned to more than one splitter output.");

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role)) return forbidden();
  const parsed = splitterSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Provide a box, splitter name, type and ratio, the input core, and (optionally) distinct output cores." }, { status: 400 });

  const { boxId, name, ratio, kind, connector, inputEndpointId, outputEndpointIds } = parsed.data;
  if (outputEndpointIds.length > ratio) return NextResponse.json({ error: `A 1:${ratio} splitter cannot have more than ${ratio} recorded outputs.` }, { status: 400 });
  const endpointIds = [inputEndpointId, ...outputEndpointIds];

  try {
    const splitter = await prisma.$transaction(async (tx) => {
      const box = await tx.asset.findFirst({
        where: { id: boxId, organizationId: session.organizationId, type: { in: ["POP", "FDT", "FAT", "CLOSURE", "TERMINAL"] } },
        select: { id: true, code: true, name: true },
      });
      if (!box) throw new Error("BOX_NOT_FOUND");
      const endpoints = await tx.fiberEndpoint.findMany({
        where: { id: { in: endpointIds }, organizationId: session.organizationId, assetId: boxId, customerId: null },
        select: { id: true, end: true, connectionSlot: { select: { id: true } }, strand: { select: { number: true, cable: { select: { code: true } } } } },
      });
      if (endpoints.length !== endpointIds.length) throw new Error("ENDPOINTS_NOT_AT_BOX");
      // A core spliced to another at this box cannot also be on a splitter.
      if (endpoints.some((e) => e.connectionSlot)) throw new Error("ENDPOINT_ALREADY_ASSIGNED");
      const assigned = await tx.opticalSplitterEndpoint.findFirst({
        where: { organizationId: session.organizationId, endpointId: { in: endpointIds } },
        select: { id: true },
      });
      if (assigned) throw new Error("ENDPOINT_ALREADY_ASSIGNED");

      const created = await tx.opticalSplitter.create({
        data: {
          organizationId: session.organizationId,
          boxId,
          name,
          ratio,
          kind,
          connector: connector ?? null,
          inputEndpointId,
          outputs: {
            // Every output exists: the first ones feed the chosen cores, the rest are ports.
            create: Array.from({ length: ratio }, (_, index) => ({
              organizationId: session.organizationId,
              endpointId: outputEndpointIds[index] ?? null,
              number: index + 1,
            })),
          },
        },
        include: {
          inputEndpoint: { select: { id: true, end: true } },
          outputs: { orderBy: { number: "asc" }, include: { endpoint: { select: { id: true, end: true } } } },
        },
      });
      await tx.opticalSplitterEndpoint.createMany({
        data: [
          { organizationId: session.organizationId, splitterId: created.id, endpointId: inputEndpointId, position: 0 },
          ...outputEndpointIds.map((endpointId, index) => ({
            organizationId: session.organizationId,
            splitterId: created.id,
            endpointId,
            position: index + 1,
          })),
        ],
      });
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "SPLITTER_PROPOSED",
          entityType: "OpticalSplitter",
          entityId: created.id,
          details: {
            label: `${box.code} · ${name} (${kind} 1:${ratio}${connector ? ` ${connector}` : ""})`,
            searchText: `${box.code} ${box.name} ${name} 1:${ratio} ${endpoints.map(endpointLabel).join(" ")}`,
            changes: { status: { from: "—", to: "PROPOSED" }, ratio: { from: "—", to: `1:${ratio}` } },
            boxId,
            name,
            ratio,
            inputEndpointId,
            outputEndpointIds,
          },
        },
      });
      return created;
    });
    return NextResponse.json(splitter, { status: 201 });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "BOX_NOT_FOUND") return NextResponse.json({ error: "Choose a supported box in this organization." }, { status: 404 });
      if (error.message === "ENDPOINTS_NOT_AT_BOX") return NextResponse.json({ error: "Every splitter strand end must be recorded in the selected box." }, { status: 400 });
      if (error.message === "ENDPOINT_ALREADY_ASSIGNED") return NextResponse.json({ error: "A selected strand end already belongs to another splitter." }, { status: 409 });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "That splitter name or strand-end assignment already exists." }, { status: 409 });
    }
    throw error;
  }
}

function endpointLabel(endpoint: { end: string; strand: { number: number; cable: { code: string } } }) {
  return `${endpoint.strand.cable.code} F${String(endpoint.strand.number).padStart(2, "0")} end ${endpoint.end}`;
}
