import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const portSchema = z.object({
  fatId: z.uuid(),
  number: z.number().int().min(1).max(256),
  customerId: z.uuid().nullable().optional(),
  strandId: z.uuid().nullable().optional(),
  dropStrandId: z.uuid().nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});

// Assigns the customer, network strand and optional customer drop on one FAT port.
export async function PUT(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const parsed = portSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid port assignment." }, { status: 400 });
  const { fatId, number, customerId = null, strandId = null, dropStrandId = null, note = null } = parsed.data;
  const organizationId = session.organizationId;
  if (strandId && dropStrandId && strandId === dropStrandId) {
    return NextResponse.json({ error: "The network strand and customer drop must be different." }, { status: 400 });
  }

  try {
    const port = await prisma.$transaction(async (tx) => {
      const fat = await tx.asset.findFirst({ where: { id: fatId, organizationId, type: "FAT" }, select: { id: true, code: true, name: true } });
      if (!fat) throw new Error("FAT_NOT_FOUND");
      const nextCustomer = customerId ? await tx.customer.findFirst({
        where: { id: customerId, organizationId },
        select: { id: true, accountRef: true, name: true },
      }) : null;
      if (customerId && !nextCustomer) {
        throw new Error("CUSTOMER_NOT_FOUND");
      }
      if (strandId && !(await tx.fiberEndpoint.findFirst({ where: { strandId, organizationId, assetId: fatId }, select: { id: true } }))) {
        throw new Error("NETWORK_STRAND_NOT_AT_FAT");
      }
      const current = await tx.fatPort.findUnique({ where: { fatId_number: { fatId, number } } });
      const relatedIds = [current?.customerId, customerId].filter((value): value is string => Boolean(value));
      const relatedCustomers = await tx.customer.findMany({
        where: { id: { in: relatedIds }, organizationId },
        select: { id: true, accountRef: true, name: true },
      });
      const customerLabel = (id: string | null | undefined) => {
        const value = relatedCustomers.find((customer) => customer.id === id);
        return value ? `${value.accountRef} · ${value.name}` : "Unassigned";
      };
      const strandIds = [current?.strandId, strandId, current?.dropStrandId, dropStrandId].filter((value): value is string => Boolean(value));
      const relatedStrands = await tx.fiberStrand.findMany({
        where: { id: { in: strandIds }, organizationId },
        select: { id: true, number: true, cable: { select: { code: true } } },
      });
      const strandLabel = (id: string | null | undefined) => {
        const value = relatedStrands.find((strand) => strand.id === id);
        return value ? `${value.cable.code} · F${String(value.number).padStart(2, "0")}` : "Unassigned";
      };
      let customerDropEndId: string | null = null;

      if (dropStrandId) {
        const dropStrand = await tx.fiberStrand.findFirst({
          where: { id: dropStrandId, organizationId },
          include: {
            cable: { select: { type: true } },
            endpoints: { select: { id: true, assetId: true, customerId: true, connectionSlot: { select: { id: true } } } },
          },
        });
        if (!dropStrand) throw new Error("DROP_STRAND_NOT_FOUND");
        if (dropStrand.cable.type !== "CABLE") throw new Error("DROP_ASSET_NOT_CABLE");
        if (dropStrand.endpoints.length !== 2) throw new Error("DROP_STRAND_ENDPOINTS_INVALID");
        if (!dropStrand.endpoints.some((endpoint) => endpoint.assetId === fatId)) throw new Error("DROP_END_NOT_AT_FAT");
        const freeEnd = dropStrand.endpoints.find((endpoint) => endpoint.assetId === null);
        if (!freeEnd || (freeEnd.customerId && freeEnd.customerId !== customerId && freeEnd.customerId !== current?.customerId)) {
          throw new Error("DROP_END_ALREADY_ASSIGNED");
        }
        if (freeEnd.connectionSlot) throw new Error("DROP_CUSTOMER_END_SPLICED");
        const alreadyUsed = await tx.fatPort.findFirst({
          where: { dropStrandId, NOT: { fatId, number } },
          select: { id: true },
        });
        if (alreadyUsed) throw new Error("DROP_STRAND_ALREADY_USED");
        if (customerId) customerDropEndId = freeEnd.id;
      }

      if (current?.dropStrandId && current.customerId
        && (current.dropStrandId !== dropStrandId || current.customerId !== customerId)) {
        await tx.fiberEndpoint.updateMany({
          where: { strandId: current.dropStrandId, customerId: current.customerId, assetId: null },
          data: { customerId: null },
        });
      }
      if (customerDropEndId && customerId) {
        await tx.fiberEndpoint.update({ where: { id: customerDropEndId }, data: { customerId } });
      }

      const saved = await tx.fatPort.upsert({
        where: { fatId_number: { fatId, number } },
        create: { organizationId, fatId, number, customerId, strandId, dropStrandId, note },
        update: { customerId, strandId, dropStrandId, note },
      });
      const label = `${fat.code} · Port ${number}`;
      // Assigning a customer converts any open reservation for this port.
      if (customerId) {
        const converted = await tx.portReservation.updateMany({
          where: { organizationId, fatId, portNumber: number, status: "OPEN" },
          data: { status: "CONVERTED", convertedAt: new Date() },
        });
        if (converted.count > 0) {
          await tx.auditEvent.create({
            data: {
              organizationId,
              actorId: session.id,
              action: "PORT_RESERVATION_CONVERTED",
              entityType: "FatPort",
              entityId: saved.id,
              details: {
                label,
                searchText: `${label} reservation converted to customer assignment`,
                changes: { reservation: { from: "OPEN", to: "CONVERTED" } },
                fatId,
                number,
                customerId,
              },
            },
          });
        }
      }
      const changes: Record<string, { from: string; to: string }> = {};
      if ((current?.customerId ?? null) !== customerId) changes.customer = { from: customerLabel(current?.customerId), to: customerLabel(customerId) };
      if ((current?.strandId ?? null) !== strandId) changes.networkStrand = { from: strandLabel(current?.strandId), to: strandLabel(strandId) };
      if ((current?.dropStrandId ?? null) !== dropStrandId) changes.dropCable = { from: strandLabel(current?.dropStrandId), to: strandLabel(dropStrandId) };
      if ((current?.note ?? null) !== note) changes.note = { from: current?.note ?? "—", to: note ?? "—" };
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorId: session.id,
          action: "FAT_PORT_ASSIGNED",
          entityType: "FatPort",
          entityId: saved.id,
          details: {
            label,
            searchText: `${label} ${fat.name} ${customerLabel(customerId)} ${strandLabel(strandId)} ${strandLabel(dropStrandId)} ${current?.note ?? ""} ${note ?? ""}`,
            changes,
            fatId,
            number,
            customerId,
            strandId,
            dropStrandId,
          },
        },
      });
      return saved;
    });
    return NextResponse.json(port);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "FAT_NOT_FOUND") return NextResponse.json({ error: "FAT not found." }, { status: 404 });
      if (error.message === "CUSTOMER_NOT_FOUND") return NextResponse.json({ error: "Customer not found." }, { status: 404 });
      if (error.message === "NETWORK_STRAND_NOT_AT_FAT") return NextResponse.json({ error: "The selected network strand is not recorded at this FAT." }, { status: 400 });
      if (error.message === "DROP_STRAND_NOT_FOUND") return NextResponse.json({ error: "Drop cable strand not found." }, { status: 404 });
      if (error.message === "DROP_ASSET_NOT_CABLE") return NextResponse.json({ error: "A customer drop must belong to a cable asset." }, { status: 400 });
      if (error.message === "DROP_STRAND_ENDPOINTS_INVALID") return NextResponse.json({ error: "The drop cable strand must have exactly two recorded ends." }, { status: 400 });
      if (error.message === "DROP_END_NOT_AT_FAT") return NextResponse.json({ error: "Record one end of the drop cable at this FAT before assigning it." }, { status: 400 });
      if (error.message === "DROP_END_ALREADY_ASSIGNED") return NextResponse.json({ error: "The customer end of this drop cable is already assigned." }, { status: 409 });
      if (error.message === "DROP_CUSTOMER_END_SPLICED") return NextResponse.json({ error: "The customer end cannot also be spliced in a box." }, { status: 409 });
      if (error.message === "DROP_STRAND_ALREADY_USED") return NextResponse.json({ error: "This drop strand is already assigned to another FAT port." }, { status: 409 });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "That drop cable strand is already assigned to another FAT port." }, { status: 409 });
    }
    throw error;
  }
}

const deleteSchema = z.object({ fatId: z.uuid(), number: z.number().int().min(1).max(256) });

export async function DELETE(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const parsed = deleteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a valid FAT port record." }, { status: 400 });
  const { fatId, number } = parsed.data;

  let result: "FAT_NOT_FOUND" | "PORT_NOT_FOUND" | "LINKED" | "DELETED";
  try {
    result = await prisma.$transaction(async (tx) => {
      const fat = await tx.asset.findFirst({ where: { id: fatId, organizationId: session.organizationId, type: "FAT" }, select: { id: true, code: true, name: true } });
      if (!fat) return "FAT_NOT_FOUND" as const;
      const port = await tx.fatPort.findUnique({ where: { fatId_number: { fatId, number } } });
      if (!port || port.organizationId !== session.organizationId) return "PORT_NOT_FOUND" as const;
      if (port.customerId || port.strandId || port.dropStrandId) return "LINKED" as const;
      const deleted = await tx.fatPort.deleteMany({
        where: { id: port.id, organizationId: session.organizationId, customerId: null, strandId: null, dropStrandId: null },
      });
      if (!deleted.count) return "LINKED" as const;
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "FAT_PORT_DELETED",
          entityType: "FatPort",
          entityId: port.id,
          details: {
            label: `${fat.code} · Port ${number}`,
            searchText: `${fat.code} ${fat.name} port ${number}`,
            changes: { status: { from: "Empty port", to: "Deleted" } },
            fatId,
            number,
          },
        },
      });
      return "DELETED" as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2003" || error.code === "P2034")) {
      return NextResponse.json({ error: "The port assignment changed while deletion was in progress. Reload before trying again." }, { status: 409 });
    }
    throw error;
  }

  if (result === "FAT_NOT_FOUND") return NextResponse.json({ error: "FAT not found." }, { status: 404 });
  if (result === "PORT_NOT_FOUND") return NextResponse.json({ error: "Port record not found." }, { status: 404 });
  if (result === "LINKED") return NextResponse.json({ error: "This port has customer, strand or drop-cable assignments. Clear those assignments before deleting it." }, { status: 409 });
  return NextResponse.json({ fatId, number, deleted: true });
}
