import { hashToken, newToken } from "@/lib/nms/customer-usage";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Wall displays (docs/p11-modules.md §15): a secret link that shows one organization's NOC wall on a
 * TV. It has no session, so nothing else in the app is reachable from it. Revoke to stop it.
 */
export const MAX_DISPLAYS = 20;

export async function createWallDisplay(organizationId: string, actorId: string, name: string) {
  const token = newToken();
  const display = await prisma.nmsWallDisplay.create({ data: { organizationId, name, tokenHash: hashToken(token), createdById: actorId }, select: { id: true, name: true } });
  await prisma.auditEvent.create({ data: { organizationId, actorId, action: "NMS_WALL_DISPLAY_CREATED", entityType: "NmsWallDisplay", entityId: display.id, details: { label: `Wall display "${name}" created` } } });
  return { ...display, token };
}

/** The organization behind a display link, or null (bad, revoked, module off or organization suspended). */
export async function findWallDisplay(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const display = await prisma.nmsWallDisplay.findUnique({ where: { tokenHash: hashToken(token) }, select: { id: true, organizationId: true, name: true, revokedAt: true, lastSeenAt: true, organization: { select: { name: true } } } });
  if (!display || display.revokedAt) return null;
  if (!(await hasModule(display.organizationId, "monitoring"))) return null; // also false when suspended
  // Last seen, at most once a minute.
  if (!display.lastSeenAt || Date.now() - display.lastSeenAt.getTime() > 60_000) {
    await prisma.nmsWallDisplay.update({ where: { id: display.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
  }
  return display;
}
