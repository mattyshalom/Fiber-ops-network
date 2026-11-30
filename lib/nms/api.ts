import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { hasModule } from "@/lib/modules";
import { isAllowedAddress } from "@/lib/nms/net";
import { prisma } from "@/lib/prisma";
import { canManageNms, canOperateNms } from "@/lib/roles";

export { createDeviceSchema, updateDeviceSchema, UUID } from "@/lib/nms/schemas";

type Level = "view" | "operate" | "manage";
const DENIED: Record<Exclude<Level, "view">, string> = {
  operate: "Only NOC engineers and administrators can do this.",
  manage: "Only administrators can add or change monitored devices.",
};

/** Signed in, NMS enabled, and allowed to act at this level. Every role can view. */
export async function requireNms(level: Level = "view") {
  const { session, response } = await requireSession();
  if (response || !session) return { response: response! };
  if (!(await hasModule(session.organizationId, "monitoring"))) return { response: NextResponse.json({ error: "Network monitoring is not enabled." }, { status: 404 }) };
  const allowed = level === "view" || (level === "operate" ? canOperateNms(session.role) : canManageNms(session.role));
  if (!allowed) return { response: NextResponse.json({ error: DENIED[level as Exclude<Level, "view">] }, { status: 403 }) };
  return { session };
}

/** Everything the screens show. Credentials are never selected; only their hint. */
export const deviceSelect = {
  id: true, name: true, kind: true, vendor: true, model: true, managementIp: true, pingEnabled: true,
  snmpVersion: true, snmpPort: true, snmpCredentialHint: true, pollIntervalSec: true, enabled: true,
  siteAssetId: true, parentId: true, state: true, stateSince: true, failureCount: true, lastPolledAt: true,
  nextPollAt: true, lastSeenAt: true, lastRttMs: true, lastLossPct: true, lastJitterMs: true, lastError: true, sysName: true, sysDescr: true,
  sysObjectId: true, uptimeSeconds: true, cpuPct: true, cpuMaxPct: true, memoryPct: true, diskPct: true, sensors: true, storage: true, createdAt: true, updatedAt: true,
  siteAsset: { select: { id: true, code: true, name: true, type: true } },
  parent: { select: { id: true, name: true, state: true } },
} as const;

/**
 * Is a device's data out of date (docs/p12-noc.md N1)? Enabled devices are stale when the poller has
 * not polled them for three of their intervals (plus a minute's slack), or never. Paused (disabled)
 * devices are not "stale": they are paused.
 */
export function freshness(d: { enabled: boolean; lastPolledAt: Date | null; pollIntervalSec: number }, now = Date.now()) {
  if (!d.enabled) return { stale: false, dataAgeSec: d.lastPolledAt ? Math.round((now - d.lastPolledAt.getTime()) / 1000) : null };
  if (!d.lastPolledAt) return { stale: true, dataAgeSec: null };
  const age = (now - d.lastPolledAt.getTime()) / 1000;
  return { stale: age > d.pollIntervalSec * 3 + 60, dataAgeSec: Math.round(age) };
}

export const interfaceSelect = {
  id: true, ifIndex: true, name: true, alias: true, ifType: true, media: true, mediaSource: true, mediaDetail: true, mediaOverride: true, speedMbps: true, adminStatus: true, operStatus: true,
  lastChangeAt: true, monitored: true, countsInTotal: true, customer: { select: { id: true, accountRef: true, name: true } }, fiberEndpointId: true, inBps: true, outBps: true, inErrorsPerMin: true, outErrorsPerMin: true, optics: true, updatedAt: true,
} as const;

/**
 * Checks that depend on the database: the address is in an allowed network,
 * the site and upstream device belong to the organization, and the upstream
 * chain does not loop back to this device. Returns an error message or null.
 */
export async function checkDeviceReferences(input: {
  organizationId: string;
  deviceId?: string;
  managementIp?: string;
  siteAssetId?: string | null;
  parentId?: string | null;
  allowedNetworks: string[];
}) {
  if (input.managementIp !== undefined && !isAllowedAddress(input.managementIp, input.allowedNetworks)) {
    return input.allowedNetworks.length
      ? `${input.managementIp} is outside the allowed management networks (${input.allowedNetworks.join(", ")}). An administrator can add its network in monitoring settings.`
      : "No management networks are allowed yet. An administrator must list them in monitoring settings before devices can be added.";
  }
  if (input.siteAssetId) {
    const site = await prisma.asset.findFirst({ where: { id: input.siteAssetId, organizationId: input.organizationId }, select: { id: true } });
    if (!site) return "The chosen site was not found.";
  }
  if (input.parentId) {
    if (input.parentId === input.deviceId) return "A device cannot be its own upstream device.";
    let cursor: string | null = input.parentId;
    for (let depth = 0; cursor && depth < 50; depth += 1) {
      const parent: { id: string; parentId: string | null } | null = await prisma.nmsDevice.findFirst({ where: { id: cursor, organizationId: input.organizationId }, select: { id: true, parentId: true } });
      if (!parent) return depth === 0 ? "The chosen upstream device was not found." : null;
      if (parent.parentId && parent.parentId === input.deviceId) return "That upstream device is already downstream of this one.";
      cursor = parent.parentId;
    }
  }
  return null;
}

/** Turns a unique-constraint failure into a message naming the clash. */
export function uniqueViolationMessage(error: unknown) {
  const target = (error as { code?: string; meta?: { target?: string[] | string } })?.code === "P2002"
    ? String((error as { meta?: { target?: string[] | string } }).meta?.target ?? "")
    : null;
  if (target === null) return null;
  return target.includes("name") ? "Another device already has this name." : "Another device already uses this address and SNMP port.";
}
