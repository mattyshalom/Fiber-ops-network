import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";

type TransactionClient = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends">;

/**
 * Lapses every OPEN port reservation whose expiry has passed. Returns the
 * number of rows moved to EXPIRED. Each release is audited so the capacity
 * history shows the full hold → release cycle.
 *
 * Idempotent: re-running only touches rows still OPEN past expiry.
 */
export async function expirePortReservations(
  organizationId: string,
  client: TransactionClient = prisma,
  now = new Date(),
): Promise<number> {
  const stale = await client.portReservation.findMany({
    where: { organizationId, status: "OPEN", expiresAt: { lt: now } },
    select: {
      id: true,
      portNumber: true,
      fat: { select: { code: true, name: true } },
    },
  });
  let expired = 0;
  for (const reservation of stale) {
    const result = await client.portReservation.updateMany({
      where: { id: reservation.id, organizationId, status: "OPEN" },
      data: { status: "EXPIRED" },
    });
    if (!result.count) continue;
    expired += 1;
    await client.auditEvent.create({
      data: {
        organizationId,
        actorId: null,
        action: "PORT_RESERVATION_EXPIRED",
        entityType: "PortReservation",
        entityId: reservation.id,
        details: {
          label: `${reservation.fat.code} · Port ${reservation.portNumber}`,
          searchText: `${reservation.fat.code} ${reservation.fat.name} port ${reservation.portNumber} reservation expired`,
          changes: { status: { from: "OPEN", to: "EXPIRED" } },
          fatCode: reservation.fat.code,
          portNumber: reservation.portNumber,
        },
      },
    });
  }
  return expired;
}
