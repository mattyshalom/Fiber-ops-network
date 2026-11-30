import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNms, UUID } from "@/lib/nms/api";
import { neighborUp, readNeighborsNow } from "@/lib/nms/neighbors";
import { readTrapStats } from "@/lib/nms/traps";
import { prisma } from "@/lib/prisma";
import { isPlatformAdmin } from "@/lib/roles";

/**
 * Routing neighbours and SNMP traps (docs/p13-operations-platform-plan.md T8). Reads only.
 *   GET [?deviceId=]                       BGP / OSPF neighbours, recent traps, receiver status
 *   POST { action: "read", deviceId }      read a router's neighbours now (NOC, administrators)
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const deviceId = new URL(request.url).searchParams.get("deviceId");
  if (deviceId && !UUID.test(deviceId)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const org = session.organizationId;
  const [neighbors, traps, stats, lease, devices] = await Promise.all([
    prisma.nmsNeighbor.findMany({ where: { organizationId: org, ...(deviceId ? { deviceId } : {}) }, orderBy: [{ protocol: "asc" }, { peer: "asc" }], include: { device: { select: { id: true, name: true } } } }),
    prisma.nmsTrap.findMany({ where: { organizationId: org, ...(deviceId ? { deviceId } : {}) }, orderBy: { receivedAt: "desc" }, take: 200, include: { device: { select: { id: true, name: true } } } }),
    readTrapStats(),
    prisma.nmsWorkerState.findUnique({ where: { key: "lease.nms-traps" }, select: { updatedAt: true } }),
    prisma.nmsDevice.findMany({ where: { organizationId: org, enabled: true }, select: { id: true, name: true, kind: true, snmpVersion: true, snmpCredentials: true } }),
  ]);
  const since = new Date(Date.now() - 86_400_000);
  const trapCount = await prisma.nmsTrap.groupBy({ by: ["deviceId"], where: { organizationId: org, receivedAt: { gte: since } }, _count: { _all: true } });
  return NextResponse.json({
    neighbors: neighbors.map((n) => ({ id: n.id, device: n.device, protocol: n.protocol, peer: n.peer, remoteAs: n.remoteAs === null ? null : Number(n.remoteAs), routerId: n.routerId, state: n.state, stateSince: n.stateSince,
      adminDown: n.adminDown, establishedSec: n.establishedSec, lastError: n.lastError, everUp: n.everUp, seenAt: n.seenAt, up: neighborUp(n as { protocol: "BGP" | "OSPF"; state: string }) })),
    traps: traps.map((t) => ({ id: String(t.id), device: t.device, receivedAt: t.receivedAt, trapOid: t.trapOid, name: t.name, action: t.action, varbinds: t.varbinds })),
    receiver: {
      // The receiver renews its lease every few seconds while it runs.
      running: !!lease && Date.now() - lease.updatedAt.getTime() < 120_000,
      port: stats?.port ?? null, startedAt: stats?.startedAt ?? null,
      // The receiver serves every organization: its counters and the addresses it turned away are
      // for the platform operator only.
      ...(isPlatformAdmin(session.role) ? { lastAt: stats?.lastAt ?? null, accepted: stats?.accepted ?? 0, rejected: stats?.rejected ?? 0, recentRejected: stats?.recentRejected ?? [] } : {}),
    },
    devices: devices.map((d) => ({ id: d.id, name: d.name, kind: d.kind, v2c: d.snmpVersion === "V2C" && !!d.snmpCredentials, trapsToday: trapCount.find((t) => t.deviceId === d.id)?._count._all ?? 0 })),
  });
}

const schema = z.object({ action: z.literal("read"), deviceId: z.string().uuid() }).strict();

export async function POST(request: Request) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a device." }, { status: 400 });
  const d = await prisma.nmsDevice.findFirst({ where: { id: parsed.data.deviceId, organizationId: session.organizationId }, select: { id: true } });
  if (!d) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  await readNeighborsNow(d.id);
  return NextResponse.json({ ok: true });
}
