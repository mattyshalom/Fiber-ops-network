import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { checkDeviceReferences, deviceSelect, interfaceSelect, requireNms, uniqueViolationMessage, updateDeviceSchema, UUID, freshness } from "@/lib/nms/api";
import { credentialHint, encryptCredentials } from "@/lib/nms/credentials";
import { loadNmsSettings, thresholdsFor } from "@/lib/nms/settings";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Device not found." }, { status: 404 });

/** GET /api/nms/devices/:id — the device with its interfaces and downstream devices, and the alarm limits the dashboard draws. */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const device = await prisma.nmsDevice.findFirst({
    where: { id, organizationId: session.organizationId },
    select: {
      ...deviceSelect,
      interfaces: { select: interfaceSelect, orderBy: { ifIndex: "asc" } },
      children: { select: { id: true, name: true, kind: true, state: true }, orderBy: { name: "asc" } },
    },
  });
  if (!device) return notFound();
  const t = thresholdsFor(await loadNmsSettings(session.organizationId));
  return NextResponse.json({ ...device, ...freshness(device), limits: { cpuAvgPct: t.cpuAvgPct, memoryPct: t.memoryPct, diskPct: t.diskPct, temperatureC: t.temperatureC, rxLowDbm: t.rxLowDbm, utilizationPct: t.utilizationPct, lossPct: t.lossPct, latencyMs: t.latencyMs } });
}

/** PATCH /api/nms/devices/:id — administrators. Omit `snmp` to keep the stored credentials; null removes SNMP. */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const parsed = updateDeviceSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid device." }, { status: 400 });
  const input = parsed.data;
  const existing = await prisma.nmsDevice.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, pingEnabled: true, snmpCredentials: true, enabled: true, state: true, name: true } });
  if (!existing) return notFound();

  const pingEnabled = input.pingEnabled ?? existing.pingEnabled;
  const snmpOn = input.snmp === undefined ? existing.snmpCredentials !== null : input.snmp !== null;
  if (!pingEnabled && !snmpOn) return NextResponse.json({ error: "Turn on ping, SNMP or both, or the device cannot be monitored." }, { status: 400 });

  const { allowedNetworks } = await loadNmsSettings(session.organizationId);
  const problem = await checkDeviceReferences({ organizationId: session.organizationId, deviceId: id, managementIp: input.managementIp, siteAssetId: input.siteAssetId, parentId: input.parentId, allowedNetworks });
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const data: Prisma.NmsDeviceUncheckedUpdateInput = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.vendor !== undefined ? { vendor: input.vendor } : {}),
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.managementIp !== undefined ? { managementIp: input.managementIp } : {}),
    ...(input.pingEnabled !== undefined ? { pingEnabled: input.pingEnabled } : {}),
    ...(input.snmpPort !== undefined ? { snmpPort: input.snmpPort } : {}),
    ...(input.pollIntervalSec !== undefined ? { pollIntervalSec: input.pollIntervalSec } : {}),
    ...(input.siteAssetId !== undefined ? { siteAssetId: input.siteAssetId } : {}),
    ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
    ...(input.snmp !== undefined
      ? input.snmp === null
        ? { snmpVersion: null, snmpCredentials: null, snmpCredentialHint: null }
        : { snmpVersion: input.snmp.version, snmpCredentials: encryptCredentials(input.snmp), snmpCredentialHint: credentialHint(input.snmp) }
      : {}),
  };
  // Pausing stops polling; resuming starts from UNKNOWN and polls at once.
  if (input.enabled === false && existing.enabled) Object.assign(data, { enabled: false, state: "PAUSED", stateSince: new Date(), failureCount: 0 });
  if (input.enabled === true && !existing.enabled) Object.assign(data, { enabled: true, state: "UNKNOWN", stateSince: new Date(), failureCount: 0, nextPollAt: new Date() });
  // A new address or credentials: poll again soon rather than at the old schedule.
  if (input.managementIp !== undefined || input.snmp !== undefined || input.snmpPort !== undefined) Object.assign(data, { nextPollAt: new Date(), failureCount: 0 });

  try {
    const device = await prisma.$transaction(async (tx) => {
      const updated = await tx.nmsDevice.update({ where: { id }, data, select: deviceSelect });
      const changed = Object.keys(input).map((key) => (key === "snmp" ? "snmp credentials" : key));
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_DEVICE_UPDATED, entityType: "NmsDevice", entityId: id,
          details: { label: `${updated.name}: ${changed.join(", ") || "no changes"}`, changed } as Prisma.InputJsonObject,
        },
      });
      return updated;
    });
    return NextResponse.json(device);
  } catch (error) {
    const message = uniqueViolationMessage(error);
    if (message) return NextResponse.json({ error: message }, { status: 409 });
    throw error;
  }
}

/** DELETE /api/nms/devices/:id — administrators. Removes its interfaces and graph history. */
export async function DELETE(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const existing = await prisma.nmsDevice.findFirst({ where: { id, organizationId: session.organizationId }, select: { id: true, name: true, managementIp: true, kind: true } });
  if (!existing) return notFound();
  await prisma.$transaction([
    prisma.nmsDevice.delete({ where: { id } }),
    prisma.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_DEVICE_DELETED, entityType: "NmsDevice", entityId: id,
        details: { label: `${existing.kind} ${existing.name} (${existing.managementIp})` },
      },
    }),
  ]);
  return NextResponse.json({ deleted: true });
}
