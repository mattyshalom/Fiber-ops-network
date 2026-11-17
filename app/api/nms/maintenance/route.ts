import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { requireNms, UUID } from "@/lib/nms/api";
import { correlateAlarms } from "@/lib/nms/alarms";
import { publish } from "@/lib/nms/live";
import { prisma } from "@/lib/prisma";

const windowSelect = {
  id: true, deviceId: true, includeDownstream: true, siteAssetId: true, startsAt: true, endsAt: true, reason: true, createdAt: true, cancelledAt: true,
  device: { select: { id: true, name: true } },
  siteAsset: { select: { id: true, code: true, name: true } },
  createdBy: { select: { displayName: true } },
} satisfies Prisma.NmsMaintenanceWindowSelect;

const MAX_DAYS = 7;
const createSchema = z.object({
  deviceId: z.string().regex(UUID).optional(),
  includeDownstream: z.boolean().default(true),
  siteAssetId: z.string().regex(UUID).optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().optional(),
  durationMinutes: z.number().int().min(5).max(MAX_DAYS * 24 * 60).optional(),
  reason: z.string().trim().min(3, "Say what the work is.").max(300),
}).strict()
  .refine((v) => !!v.deviceId !== !!v.siteAssetId, "Choose either a device or a site.")
  .refine((v) => !!v.endsAt !== !!v.durationMinutes, "Give either an end time or a duration.");

/**
 * GET  /api/nms/maintenance — windows that are active or upcoming, and those that ended in the last 7 days.
 * POST /api/nms/maintenance — plan a window (NOC and administrators). During
 *      it, alarms for the device (and, by default, everything downstream of it)
 *      or for every device at the site are recorded but not announced.
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const now = new Date();
  const windows = await prisma.nmsMaintenanceWindow.findMany({
    where: { organizationId: session.organizationId, endsAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } },
    select: windowSelect,
    orderBy: { startsAt: "asc" },
  });
  const status = (w: { startsAt: Date; endsAt: Date; cancelledAt: Date | null }) => (w.cancelledAt ? "CANCELLED" : w.endsAt <= now ? "ENDED" : w.startsAt <= now ? "ACTIVE" : "UPCOMING");
  return NextResponse.json(windows.map((w) => ({ ...w, status: status(w) })));
}

export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid maintenance window." }, { status: 400 });
  const input = parsed.data;
  const organizationId = session.organizationId;
  const startsAt = input.startsAt ?? new Date();
  const endsAt = input.endsAt ?? new Date(startsAt.getTime() + input.durationMinutes! * 60_000);
  if (endsAt <= startsAt) return NextResponse.json({ error: "The window must end after it starts." }, { status: 400 });
  if (endsAt.getTime() - startsAt.getTime() > MAX_DAYS * 86_400_000) return NextResponse.json({ error: `A window can last at most ${MAX_DAYS} days.` }, { status: 400 });
  if (endsAt <= new Date()) return NextResponse.json({ error: "The window has already ended." }, { status: 400 });

  const target = input.deviceId
    ? await prisma.nmsDevice.findFirst({ where: { id: input.deviceId, organizationId }, select: { name: true } })
    : await prisma.asset.findFirst({ where: { id: input.siteAssetId, organizationId }, select: { name: true } });
  if (!target) return NextResponse.json({ error: input.deviceId ? "Device not found." : "Site not found." }, { status: 404 });

  const created = await prisma.$transaction(async (tx) => {
    const window = await tx.nmsMaintenanceWindow.create({
      data: { organizationId, deviceId: input.deviceId ?? null, includeDownstream: input.deviceId ? input.includeDownstream : false, siteAssetId: input.siteAssetId ?? null, startsAt, endsAt, reason: input.reason, createdById: session.id },
      select: windowSelect,
    });
    await tx.auditEvent.create({
      data: {
        organizationId, actorId: session.id, action: AUDIT.NMS_MAINTENANCE_CREATED, entityType: "NmsMaintenanceWindow", entityId: window.id,
        details: { label: `Maintenance on ${target.name}${input.deviceId && input.includeDownstream ? " and downstream" : ""}: ${input.reason}`, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
      },
    });
    return window;
  });
  if (startsAt <= new Date()) {
    await correlateAlarms(organizationId);
  }
  await publish([organizationId], "maintenance");
  return NextResponse.json(created, { status: 201 });
}
