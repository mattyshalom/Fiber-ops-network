import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { alertRecipients, alertSettingsSchema, readAlertSettings, stockLevels } from "@/lib/inventory-stock";
import { prisma } from "@/lib/prisma";
import { canManageInventory, canViewInventory } from "@/lib/roles";

/**
 * Low-stock alerts (docs/p13-operations-platform-plan.md T11).
 *   GET   the settings, who would receive them, and the items low now
 *   PUT   { enabled, at, toManagers, groupIds } (inventory managers)
 */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewInventory(session.role)) return NextResponse.json({ error: "Your role cannot access inventory." }, { status: 403 });
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  const s = readAlertSettings(org.settings);
  const [lines, recipients, groups] = await Promise.all([
    stockLevels(session.organizationId), alertRecipients(session.organizationId, s),
    prisma.nmsTelegramChat.findMany({ where: { organizationId: session.organizationId }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
  ]);
  return NextResponse.json({ ...s, recipients: recipients.length, groups, low: lines.filter((l) => l.low) });
}

export async function PUT(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageInventory(session.role)) return NextResponse.json({ error: "Only inventory managers change alerts." }, { status: 403 });
  const parsed = alertSettingsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the settings." }, { status: 400 });
  await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), inventoryAlerts: parsed.data } as Prisma.InputJsonValue } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "INVENTORY_ALERTS_UPDATED", entityType: "Organization", entityId: session.organizationId, details: { label: `Low-stock alerts ${parsed.data.enabled ? `on at ${parsed.data.at}` : "off"}` } } });
  });
  return NextResponse.json(parsed.data);
}
