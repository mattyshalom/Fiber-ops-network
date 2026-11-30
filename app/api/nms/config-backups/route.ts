import { NextResponse } from "next/server";
import { z } from "zod";
import { backupMethod, backupNow, METHOD_LABEL, METHOD_PROTOCOL, reviewChanges } from "@/lib/config-backup/service";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";
import { cliLoginSchema, setCliLogin } from "@/lib/provisioning/service";
import { canManageNms } from "@/lib/roles";

/**
 * Configuration backup (docs/p13-operations-platform-plan.md T7). Reads only.
 *   GET                       devices that can be backed up, with their last backup
 *   GET ?deviceId=            that device's versions (no text)
 *   POST { action: "enable", deviceId, enabled }   administrators
 *   POST { action: "login", deviceId, login|null } administrators with two-step sign-in
 *   POST { action: "now", deviceId }               NOC and administrators
 *   POST { action: "review", deviceId }            NOC and administrators: changes looked at
 */
export async function GET(request: Request) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const deviceId = new URL(request.url).searchParams.get("deviceId");
  if (deviceId) {
    if (!UUID.test(deviceId)) return NextResponse.json({ error: "Device not found." }, { status: 404 });
    const versions = await prisma.deviceConfigBackup.findMany({ where: { organizationId: session.organizationId, deviceId }, orderBy: { takenAt: "desc" }, take: 200,
      select: { id: true, method: true, trigger: true, takenAt: true, lastSeenAt: true, lines: true, bytes: true, added: true, removed: true, reviewedAt: true } });
    return NextResponse.json({ versions });
  }
  const [devices, me] = await Promise.all([
    prisma.nmsDevice.findMany({ where: { organizationId: session.organizationId }, orderBy: [{ kind: "asc" }, { name: "asc" }],
      select: { id: true, name: true, kind: true, vendor: true, model: true, sysObjectId: true, state: true, configBackup: true, configBackupAt: true, configBackupError: true, cliProtocol: true, cliPort: true, cliCredentialHint: true,
        _count: { select: { configBackups: true } },
        configBackups: { orderBy: { takenAt: "desc" }, take: 1, select: { id: true, takenAt: true, lastSeenAt: true, added: true, removed: true, reviewedAt: true, lines: true } } } }),
    prisma.user.findUnique({ where: { id: session.id }, select: { totpEnabledAt: true } }),
  ]);
  const unreviewed = await prisma.deviceConfigBackup.groupBy({ by: ["deviceId"], where: { organizationId: session.organizationId, reviewedAt: null }, _count: { _all: true } });
  const now = await prisma.nmsWorkerState.findMany({ where: { key: { in: devices.map((d) => `config.backup.${d.id}`) }, value: { startsWith: "2000-" } }, select: { key: true } });
  return NextResponse.json({
    me: { canManage: canManageNms(session.role), twoFactor: !!me?.totpEnabledAt },
    devices: devices.flatMap(({ sysObjectId, configBackups, _count, ...d }) => {
      const method = backupMethod({ ...d, sysObjectId });
      if (!method) return [];
      return [{ ...d, method, methodLabel: METHOD_LABEL[method], needs: METHOD_PROTOCOL[method], loginOk: d.cliProtocol === METHOD_PROTOCOL[method] && !!d.cliCredentialHint,
        versions: _count.configBackups, latest: configBackups[0] ?? null, unreviewed: unreviewed.find((u) => u.deviceId === d.id)?._count._all ?? 0,
        pending: now.some((n) => n.key === `config.backup.${d.id}`) }];
    }),
  });
}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("enable"), deviceId: z.string().uuid(), enabled: z.boolean() }).strict(),
  z.object({ action: z.literal("login"), deviceId: z.string().uuid(), login: cliLoginSchema.nullable() }).strict(),
  z.object({ action: z.literal("now"), deviceId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("review"), deviceId: z.string().uuid() }).strict(),
]);

export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.clone().json().catch(() => null));
  const level = parsed.success && (parsed.data.action === "enable" || parsed.data.action === "login") ? "manage" : "operate";
  const { session, response } = await requireNms(level);
  if (!session) return response;
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  const body = parsed.data;
  const device = await prisma.nmsDevice.findFirst({ where: { id: body.deviceId, organizationId: session.organizationId }, select: { id: true, name: true, kind: true, vendor: true, sysObjectId: true, configBackup: true, cliProtocol: true, cliCredentials: true } });
  if (!device) return NextResponse.json({ error: "Device not found." }, { status: 404 });
  const method = backupMethod(device);
  if (!method) return NextResponse.json({ error: "Backup is available for MikroTik routers and VSOL OLTs." }, { status: 409 });
  const audit = (action: string, label: string) => prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action, entityType: "NmsDevice", entityId: device.id, details: { label, searchText: label } } });

  if (body.action === "enable") {
    if (body.enabled && (!device.cliCredentials || device.cliProtocol !== METHOD_PROTOCOL[method])) return NextResponse.json({ error: `Save the ${METHOD_PROTOCOL[method] === "REST" ? "REST API" : "Telnet"} login first.` }, { status: 409 });
    await prisma.nmsDevice.update({ where: { id: device.id }, data: { configBackup: body.enabled, ...(body.enabled ? {} : { configBackupError: null }) } });
    await audit(body.enabled ? "CONFIG_BACKUP_ENABLED" : "CONFIG_BACKUP_DISABLED", `${device.name} nightly configuration backup ${body.enabled ? "on" : "off"}`);
    return NextResponse.json({ ok: true });
  }
  if (body.action === "login") {
    if (!(await prisma.user.findUnique({ where: { id: session.id }, select: { totpEnabledAt: true } }))?.totpEnabledAt) return NextResponse.json({ error: "Saving a device login needs two-step sign-in on your account." }, { status: 403 });
    if (body.login && body.login.protocol !== METHOD_PROTOCOL[method]) return NextResponse.json({ error: `${device.name} is backed up over ${METHOD_PROTOCOL[method] === "REST" ? "the REST API" : "Telnet"}.` }, { status: 400 });
    await setCliLogin(session.organizationId, device.id, body.login);
    // No login, no backup.
    if (!body.login && device.configBackup) await prisma.nmsDevice.update({ where: { id: device.id }, data: { configBackup: false } });
    await audit(body.login ? "DEVICE_CLI_LOGIN_SAVED" : "DEVICE_CLI_LOGIN_REMOVED", `${device.name} login ${body.login ? `saved (${body.login.protocol}, user ${body.login.username})` : "removed"}`);
    return NextResponse.json({ ok: true });
  }
  if (body.action === "now") {
    if (!device.configBackup) return NextResponse.json({ error: "Turn backup on for this device first." }, { status: 409 });
    await backupNow(device.id);
    return NextResponse.json({ ok: true });
  }
  await reviewChanges(session.organizationId, device.id, session.id);
  await audit("CONFIG_CHANGE_REVIEWED", `${device.name} configuration change reviewed`);
  return NextResponse.json({ ok: true });
}
