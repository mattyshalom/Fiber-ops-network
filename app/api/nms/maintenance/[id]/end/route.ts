import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { requireNms, UUID } from "@/lib/nms/api";
import { correlateAlarms } from "@/lib/nms/alarms";
import { publish } from "@/lib/nms/live";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/nms/maintenance/:id/end — end an active window now, or cancel an
 * upcoming one (NOC and administrators). Alarms that were held back surface at once.
 */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Maintenance window not found." }, { status: 404 });
  const window = await prisma.nmsMaintenanceWindow.findFirst({ where: { id, organizationId: session.organizationId }, include: { device: { select: { name: true } }, siteAsset: { select: { name: true } } } });
  if (!window) return NextResponse.json({ error: "Maintenance window not found." }, { status: 404 });
  const now = new Date();
  if (window.cancelledAt || window.endsAt <= now) return NextResponse.json({ error: "This window is already over." }, { status: 409 });
  const upcoming = window.startsAt > now;
  await prisma.$transaction([
    prisma.nmsMaintenanceWindow.update({ where: { id }, data: upcoming ? { cancelledAt: now } : { endsAt: now } }),
    prisma.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_MAINTENANCE_ENDED, entityType: "NmsMaintenanceWindow", entityId: id,
        details: { label: `${upcoming ? "Cancelled" : "Ended"} maintenance on ${window.device?.name ?? window.siteAsset?.name ?? "—"}: ${window.reason}` },
      },
    }),
  ]);
  await correlateAlarms(session.organizationId, now);
  await publish([session.organizationId], "maintenance");
  return NextResponse.json({ ended: true, cancelled: upcoming });
}
