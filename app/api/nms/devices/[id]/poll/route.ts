import { NextResponse } from "next/server";
import { deviceSelect, requireNms, UUID } from "@/lib/nms/api";
import { afterPolls, pollDevice } from "@/lib/nms/poller";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/nms/devices/:id/poll — poll one device now (NOC and administrators),
 * e.g. to test new credentials. Returns the outcome and the updated device.
 * A poll takes at most a few seconds (SNMP timeout 2 s with one retry).
 */
export async function POST(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const device = await prisma.nmsDevice.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, enabled: true } });
  if (!device) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  if (!device.enabled) return NextResponse.json({ error: "Monitoring of this device is paused. Resume it first." }, { status: 409 });
  const outcome = await pollDevice(id);
  await afterPolls([outcome]);
  const updated = await prisma.nmsDevice.findUnique({ where: { id }, select: deviceSelect });
  return NextResponse.json({ outcome, device: updated });
}
