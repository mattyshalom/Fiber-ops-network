import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { requireNms } from "@/lib/nms/api";
import { credentialHint, encryptCredentials } from "@/lib/nms/credentials";
import { importTemplate, parseDeviceCsv, type ImportIssue } from "@/lib/nms/import";
import { isAllowedAddress } from "@/lib/nms/net";
import { loadNmsSettings } from "@/lib/nms/settings";
import { prisma } from "@/lib/prisma";

/**
 * GET  /api/nms/devices/import — CSV template.
 * POST /api/nms/devices/import { csv } — administrators. All or nothing: every
 *      row is checked first (format, allowed networks, sites, upstream
 *      devices, clashes with existing devices) and nothing is saved if any row
 *      has a problem. `parent` may name a device in the same file or an existing one.
 */
export async function GET() {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  return new NextResponse(importTemplate(), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="nms-devices-template.csv"' } });
}

export async function POST(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const body = (await request.json().catch(() => null)) as { csv?: unknown } | null;
  if (typeof body?.csv !== "string" || !body.csv.trim()) return NextResponse.json({ error: "Send { csv: \"...\" } with a header row." }, { status: 400 });
  if (body.csv.length > 1_000_000) return NextResponse.json({ error: "The file is larger than 1 MB." }, { status: 413 });

  const { devices, issues } = parseDeviceCsv(body.csv);
  const organizationId = session.organizationId;
  // Header problems stop everything; otherwise every parsed row is also checked
  // against the database so all problems are reported in one pass.
  const headerProblem = issues.some((issue) => issue.row === 1);
  if (!headerProblem) {
    const { allowedNetworks } = await loadNmsSettings(organizationId);
    const siteCodes = [...new Set(devices.map((d) => d.siteCode).filter((c): c is string => !!c))];
    const [sites, existing] = await Promise.all([
      prisma.asset.findMany({ where: { organizationId, code: { in: siteCodes } }, select: { id: true, code: true } }),
      prisma.nmsDevice.findMany({ where: { organizationId }, select: { id: true, name: true, managementIp: true, snmpPort: true } }),
    ]);
    const siteByCode = new Map(sites.map((s) => [s.code, s.id]));
    const existingByName = new Map(existing.map((d) => [d.name.toLowerCase(), d]));
    const existingAddresses = new Set(existing.map((d) => `${d.managementIp}:${d.snmpPort}`));
    const fileNames = new Set(devices.map((d) => d.name.toLowerCase()));
    const parsedRows = new Set(devices.map((d) => d.row));
    const rowsInFile = new Set([...parsedRows, ...issues.map((i) => i.row)]);
    for (const device of devices) {
      if (!isAllowedAddress(device.managementIp, allowedNetworks)) issues.push({ row: device.row, message: `${device.managementIp} is outside the allowed management networks.` });
      if (existingByName.has(device.name.toLowerCase())) issues.push({ row: device.row, message: `A device named "${device.name}" already exists.` });
      if (existingAddresses.has(`${device.managementIp}:${device.snmpPort}`)) issues.push({ row: device.row, message: `${device.managementIp}:${device.snmpPort} is already monitored.` });
      if (device.siteCode && !siteByCode.has(device.siteCode)) issues.push({ row: device.row, message: `No asset with code "${device.siteCode}".` });
      if (device.parentName) {
        const key = device.parentName.toLowerCase();
        if (key === device.name.toLowerCase()) issues.push({ row: device.row, message: "A device cannot be its own parent." });
        else if (!fileNames.has(key) && !existingByName.has(key) && rowsInFile.size === parsedRows.size) issues.push({ row: device.row, message: `No device named "${device.parentName}" in this file or already monitored.` });
      }
    }
    // Upstream links inside the file must not form a loop.
    const parentOf = new Map(devices.map((d) => [d.name.toLowerCase(), d.parentName?.toLowerCase() ?? null]));
    for (const device of devices) {
      const seen = new Set<string>([device.name.toLowerCase()]);
      for (let cursor = parentOf.get(device.name.toLowerCase()); cursor && parentOf.has(cursor); cursor = parentOf.get(cursor)) {
        if (seen.has(cursor)) { issues.push({ row: device.row, message: "Its parent chain loops back to itself." }); break; }
        seen.add(cursor);
      }
    }

    if (!issues.length) {
      const created = await prisma.$transaction(async (tx) => {
        const ids = new Map<string, string>();
        for (const device of devices) {
          const row = await tx.nmsDevice.create({
            data: {
              organizationId, name: device.name, kind: device.kind, vendor: device.vendor ?? null, model: device.model ?? null,
              managementIp: device.managementIp, pingEnabled: device.pingEnabled, snmpVersion: device.snmp?.version ?? null,
              snmpPort: device.snmpPort, snmpCredentials: device.snmp ? encryptCredentials(device.snmp) : null,
              snmpCredentialHint: device.snmp ? credentialHint(device.snmp) : null, pollIntervalSec: device.pollIntervalSec,
              siteAssetId: device.siteCode ? siteByCode.get(device.siteCode)! : null,
            },
            select: { id: true },
          });
          ids.set(device.name.toLowerCase(), row.id);
        }
        for (const device of devices) {
          if (!device.parentName) continue;
          const key = device.parentName.toLowerCase();
          await tx.nmsDevice.update({ where: { id: ids.get(device.name.toLowerCase())! }, data: { parentId: ids.get(key) ?? existingByName.get(key)!.id } });
        }
        await tx.auditEvent.create({
          data: {
            organizationId, actorId: session.id, action: AUDIT.NMS_DEVICES_IMPORTED, entityType: "NmsDevice", entityId: organizationId,
            details: { label: `Imported ${devices.length} monitored device(s)`, devices: devices.map((d) => d.name) } as Prisma.InputJsonObject,
          },
        });
        return devices.length;
      }, { timeout: 60_000 });
      return NextResponse.json({ created }, { status: 201 });
    }
  }
  const sorted: ImportIssue[] = issues.sort((a, b) => a.row - b.row);
  return NextResponse.json({ error: `Nothing was imported: ${sorted.length} problem(s) found.`, issues: sorted.slice(0, 200) }, { status: 400 });
}
