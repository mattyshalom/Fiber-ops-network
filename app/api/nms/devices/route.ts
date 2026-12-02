import { pollerIsolatedSince } from "@/lib/nms/isolation";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { checkDeviceReferences, createDeviceSchema, deviceSelect, requireNms, uniqueViolationMessage, freshness } from "@/lib/nms/api";
import { credentialHint, encryptCredentials } from "@/lib/nms/credentials";
import { loadNmsSettings } from "@/lib/nms/settings";
import { prisma } from "@/lib/prisma";

/**
 * GET  /api/nms/devices — the organization's monitored devices, state counts,
 *      interface counts (up / total) per device, and the busiest ports.
 * POST /api/nms/devices — add a device (administrators). SNMP credentials are
 *      encrypted and never returned.
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const [devices, interfaceCounts, monitoredInterfaces, busiest] = await Promise.all([
    prisma.nmsDevice.findMany({ where: { organizationId: session.organizationId }, select: deviceSelect, orderBy: [{ kind: "asc" }, { name: "asc" }] }),
    prisma.nmsInterface.groupBy({ by: ["deviceId", "operStatus"], where: { organizationId: session.organizationId }, _count: { _all: true } }),
    prisma.nmsInterface.count({ where: { organizationId: session.organizationId, monitored: true } }),
    // Physical ports carrying the most traffic relative to their speed, on devices that answer.
    prisma.$queryRaw<Array<{ id: string; deviceId: string; deviceName: string; name: string; alias: string | null; speedMbps: number; inBps: number | null; outBps: number | null; media: string; monitored: boolean; utilization: number }>>`
      SELECT i.id, i."deviceId", d.name AS "deviceName", i.name, i.alias, i."speedMbps", i."inBps", i."outBps",
             COALESCE(i."mediaOverride", i.media) AS media, i.monitored,
             (GREATEST(COALESCE(i."inBps", 0), COALESCE(i."outBps", 0)) / (i."speedMbps" * 1000000))::float8 AS utilization
      FROM "NmsInterface" i JOIN "NmsDevice" d ON d.id = i."deviceId"
      WHERE i."organizationId" = ${session.organizationId}::uuid AND d.enabled AND d.state IN ('UP', 'DEGRADED')
        AND i."operStatus" = 'up' AND i."speedMbps" > 0 AND (i."inBps" IS NOT NULL OR i."outBps" IS NOT NULL)
        AND COALESCE(i."mediaOverride", i.media) <> 'VIRTUAL'
      ORDER BY utilization DESC
      LIMIT 8`,
  ]);
  const counts = new Map<string, { up: number; total: number }>();
  for (const row of interfaceCounts) {
    if (row.operStatus === "notPresent") continue;
    const entry = counts.get(row.deviceId) ?? { up: 0, total: 0 };
    entry.total += row._count._all;
    if (row.operStatus === "up") entry.up += row._count._all;
    counts.set(row.deviceId, entry);
  }
  const summary = { UP: 0, DEGRADED: 0, DOWN: 0, UNKNOWN: 0, PAUSED: 0 } as Record<string, number>;
  for (const device of devices) summary[device.state] += 1;
  // Fleet totals for the overview (docs/p12-noc.md N2): physical ports present, up, and with traffic history.
  let interfacesTotal = 0; let interfacesUp = 0;
  for (const c of counts.values()) { interfacesTotal += c.total; interfacesUp += c.up; }
  return NextResponse.json({
    // The poller paused itself: the server running it cannot reach any device (lib/nms/isolation.ts).
    pollerIsolatedSince: await pollerIsolatedSince(),
    summary,
    totals: { interfaces: interfacesTotal, interfacesUp, monitoredInterfaces },
    devices: devices.map((device) => ({ ...device, ...freshness(device), interfaces: counts.get(device.id) ?? { up: 0, total: 0 } })),
    busiest,
  });
}

export async function POST(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const parsed = createDeviceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid device." }, { status: 400 });
  const input = parsed.data;
  const { allowedNetworks } = await loadNmsSettings(session.organizationId);
  const problem = await checkDeviceReferences({ organizationId: session.organizationId, managementIp: input.managementIp, siteAssetId: input.siteAssetId, parentId: input.parentId, allowedNetworks });
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  try {
    const device = await prisma.$transaction(async (tx) => {
      const created = await tx.nmsDevice.create({
        data: {
          organizationId: session.organizationId,
          name: input.name, kind: input.kind, vendor: input.vendor ?? null, model: input.model ?? null,
          managementIp: input.managementIp, pingEnabled: input.pingEnabled,
          snmpVersion: input.snmp?.version ?? null, snmpPort: input.snmpPort,
          snmpCredentials: input.snmp ? encryptCredentials(input.snmp) : null,
          snmpCredentialHint: input.snmp ? credentialHint(input.snmp) : null,
          pollIntervalSec: input.pollIntervalSec, enabled: input.enabled,
          state: input.enabled ? "UNKNOWN" : "PAUSED",
          siteAssetId: input.siteAssetId, parentId: input.parentId,
        },
        select: deviceSelect,
      });
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_DEVICE_CREATED, entityType: "NmsDevice", entityId: created.id,
          details: { label: `${created.kind} ${created.name} (${created.managementIp})`, snmp: created.snmpCredentialHint, ping: created.pingEnabled } as Prisma.InputJsonObject,
        },
      });
      return created;
    });
    return NextResponse.json(device, { status: 201 });
  } catch (error) {
    const message = uniqueViolationMessage(error);
    if (message) return NextResponse.json({ error: message }, { status: 409 });
    throw error;
  }
}
