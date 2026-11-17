import { NextResponse } from "next/server";
import { requireNms } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/nms/states — a small snapshot of every device's state, for the
 * browser alert watcher (app/nms-alert-watcher.tsx), which compares
 * snapshots and announces changes ("core-1 is down").
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const devices = await prisma.nmsDevice.findMany({
    where: { organizationId: session.organizationId },
    select: { id: true, name: true, kind: true, state: true, stateSince: true, lastError: true, managementIp: true },
    orderBy: { name: "asc" },
  });
  return NextResponse.json({ at: new Date().toISOString(), devices });
}
