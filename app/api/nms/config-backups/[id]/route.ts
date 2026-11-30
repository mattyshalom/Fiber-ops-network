import { NextResponse } from "next/server";
import { diff, maskSecrets } from "@/lib/config-backup/text";
import { requireNms, UUID } from "@/lib/nms/api";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";
import { decryptSecret } from "@/lib/webhooks/crypto";

type Context = { params: Promise<{ id: string }> };

/**
 * GET /api/nms/config-backups/:id[?against=<id>]
 *   The version's text with secrets masked, and what changed since the previous version (or
 *   since `against`). Anyone with monitoring may look.
 * GET /api/nms/config-backups/:id?raw=1
 *   The text exactly as read, as a file: administrators with two-step sign-in; audited.
 */
export async function GET(request: Request, { params }: Context) {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Version not found." }, { status: 404 });
  const url = new URL(request.url);
  const v = await prisma.deviceConfigBackup.findFirst({ where: { id, organizationId: session.organizationId }, include: { device: { select: { name: true } } } });
  if (!v) return NextResponse.json({ error: "Version not found." }, { status: 404 });
  const text = decryptSecret(v.content);

  if (url.searchParams.get("raw") === "1") {
    const user = await prisma.user.findUnique({ where: { id: session.id }, select: { totpEnabledAt: true } });
    if (!isAdminRole(session.role) || !user?.totpEnabledAt) return NextResponse.json({ error: "Downloading the full configuration (with its secrets) is for administrators with two-step sign-in." }, { status: 403 });
    await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "CONFIG_BACKUP_DOWNLOADED", entityType: "DeviceConfigBackup", entityId: v.id,
      details: { label: `${v.device.name} configuration of ${v.takenAt.toISOString()} downloaded`, searchText: `${v.device.name} configuration downloaded` } } });
    const name = `${v.device.name}-${v.takenAt.toISOString().slice(0, 16).replace(/[:T]/g, "")}.${v.method === "MIKROTIK_EXPORT" ? "rsc" : "txt"}`.replace(/[^A-Za-z0-9._-]/g, "_");
    return new NextResponse(text, { headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } });
  }

  const againstId = url.searchParams.get("against");
  const base = againstId && UUID.test(againstId)
    ? await prisma.deviceConfigBackup.findFirst({ where: { id: againstId, deviceId: v.deviceId, organizationId: session.organizationId } })
    : await prisma.deviceConfigBackup.findFirst({ where: { deviceId: v.deviceId, takenAt: { lt: v.takenAt } }, orderBy: { takenAt: "desc" } });
  const masked = maskSecrets(text);
  const change = base ? diff(maskSecrets(decryptSecret(base.content)), masked) : null;
  return NextResponse.json({
    id: v.id, device: v.device.name, deviceId: v.deviceId, method: v.method, trigger: v.trigger, takenAt: v.takenAt, lastSeenAt: v.lastSeenAt, lines: v.lines, added: v.added, removed: v.removed, reviewedAt: v.reviewedAt,
    text: masked,
    against: base ? { id: base.id, takenAt: base.takenAt } : null,
    diff: change,
  }, { headers: { "Cache-Control": "no-store" } });
}
