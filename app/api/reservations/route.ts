import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canReservePorts, requireSession } from "@/lib/api";
import { expirePortReservations } from "@/lib/reservations";
import { prisma } from "@/lib/prisma";

const FAT_TYPES = ["FAT", "TERMINAL"] as const;

const reserveSchema = z.object({
  fatId: z.uuid(),
  portNumber: z.number().int().min(1).max(256),
  customerId: z.uuid().nullable().optional(),
  // Hours until the reservation lapses; capped so stale holds cannot linger.
  expiresInHours: z.number().int().min(1).max(24 * 30).default(72),
});

const actionSchema = z.object({
  reservationId: z.uuid(),
  operation: z.enum(["CANCEL"]),
});

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const search = new URL(request.url).searchParams;
  const fatId = search.get("fatId");
  const reservations = await prisma.portReservation.findMany({
    where: {
      organizationId: session.organizationId,
      ...(fatId ? { fatId } : {}),
    },
    include: {
      fat: { select: { code: true, name: true } },
      customer: { select: { accountRef: true, name: true } },
      reservedBy: { select: { displayName: true } },
    },
    orderBy: [{ expiresAt: "asc" }, { createdAt: "desc" }],
    take: 500,
  });
  return NextResponse.json(reservations);
}

/**
 * Holds a FAT port for a prospect. Double-booking is prevented by a partial
 * unique key over (fatId, portNumber) for OPEN reservations, enforced inside
 * a serializable transaction together with the port-assignment check.
 */
export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canReservePorts(session.role)) {
    return NextResponse.json({ error: "Your role cannot reserve terminal capacity." }, { status: 403 });
  }
  const parsed = reserveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Reservation details are invalid.", issues: parsed.error.issues }, { status: 400 });
  const { fatId, portNumber, customerId = null, expiresInHours } = parsed.data;

  try {
    const reservation = await prisma.$transaction(async (tx) => {
      const fat = await tx.asset.findFirst({
        where: { id: fatId, organizationId: session.organizationId, type: { in: [...FAT_TYPES] } },
        select: { id: true, code: true, name: true, status: true },
      });
      if (!fat) throw new Error("FAT_NOT_FOUND");
      if (customerId) {
        const customer = await tx.customer.findFirst({ where: { id: customerId, organizationId: session.organizationId }, select: { id: true } });
        if (!customer) throw new Error("CUSTOMER_NOT_FOUND");
      }
      // An already-assigned port cannot be reserved.
      const assigned = await tx.fatPort.findUnique({ where: { fatId_number: { fatId, number: portNumber } } });
      if (assigned && assigned.organizationId === session.organizationId && (assigned.customerId || assigned.strandId)) {
        throw new Error("PORT_OCCUPIED");
      }
      // Lapse any reservations that have passed their expiry before checking.
      await tx.portReservation.updateMany({
        where: { organizationId: session.organizationId, fatId, portNumber, status: "OPEN", expiresAt: { lt: new Date() } },
        data: { status: "EXPIRED" },
      });
      const clashing = await tx.portReservation.findFirst({
        where: { organizationId: session.organizationId, fatId, portNumber, status: "OPEN" },
        select: { id: true },
      });
      if (clashing) throw new Error("ALREADY_RESERVED");
      const created = await tx.portReservation.create({
        data: {
          organizationId: session.organizationId,
          fatId,
          portNumber,
          customerId,
          reservedById: session.id,
          expiresAt: new Date(Date.now() + expiresInHours * 3_600_000),
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "PORT_RESERVED",
          entityType: "PortReservation",
          entityId: created.id,
          details: {
            label: `${fat.code} · Port ${portNumber}`,
            searchText: `${fat.code} ${fat.name} port ${portNumber} reserved`,
            changes: { status: { from: "—", to: "OPEN" } },
            fatId,
            portNumber,
            customerId,
            expiresAt: created.expiresAt.toISOString(),
          },
        },
      });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    // Lapsed sibling rows are already expired inside the transaction; also sweep
    // the organization's other stale holds so listings stay truthful.
    await expirePortReservations(session.organizationId).catch(() => undefined);
    return NextResponse.json(reservation, { status: 201 });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "FAT_NOT_FOUND") return NextResponse.json({ error: "Terminal not found in this organization." }, { status: 404 });
      if (error.message === "CUSTOMER_NOT_FOUND") return NextResponse.json({ error: "Customer not found in this organization." }, { status: 404 });
      if (error.message === "PORT_OCCUPIED") return NextResponse.json({ error: "This port is already assigned and cannot be reserved." }, { status: 409 });
      if (error.message === "ALREADY_RESERVED") return NextResponse.json({ error: "This port already has an open reservation." }, { status: 409 });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
      return NextResponse.json({ error: "This port was just reserved by someone else. Reload and choose another port." }, { status: 409 });
    }
    throw error;
  }
}

export async function PATCH(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canReservePorts(session.role)) {
    return NextResponse.json({ error: "Your role cannot change reservations." }, { status: 403 });
  }
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Reservation action is invalid." }, { status: 400 });

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.portReservation.findFirst({
      where: { id: parsed.data.reservationId, organizationId: session.organizationId, status: "OPEN" },
      include: { fat: { select: { code: true, name: true } } },
    });
    if (!existing) return null;
    const result = await tx.portReservation.updateMany({
      where: { id: existing.id, organizationId: session.organizationId, status: "OPEN" },
      data: { status: "CANCELLED" },
    });
    if (!result.count) return null;
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "PORT_RESERVATION_CANCELLED",
        entityType: "PortReservation",
        entityId: existing.id,
        details: {
          label: `${existing.fat.code} · Port ${existing.portNumber}`,
          searchText: `${existing.fat.code} ${existing.fat.name} port ${existing.portNumber} reservation cancelled`,
          changes: { status: { from: "OPEN", to: "CANCELLED" } },
        },
      },
    });
    return tx.portReservation.findFirst({ where: { id: existing.id, organizationId: session.organizationId } });
  });
  if (!updated) return NextResponse.json({ error: "Reservation not found or no longer open." }, { status: 404 });
  return NextResponse.json(updated);
}
