import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { requireBilling } from "@/lib/billing/api";
import { digestSettingsSchema, readDigestSettings, sendDigest } from "@/lib/billing/digest";
import { telegramConfig } from "@/lib/nms/telegram";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { prisma } from "@/lib/prisma";

/** What the screen needs: the settings, the groups to choose from, and who would receive it. */
async function view(organizationId: string) {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const [groups, adminsConnected] = await Promise.all([
    prisma.nmsTelegramChat.findMany({ where: { organizationId }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    prisma.nmsAlertPreference.count({ where: { organizationId, telegram: true, telegramChatId: { not: null }, user: { role: { in: ["ORG_ADMIN", "PLATFORM_ADMIN"] }, isActive: true } } }),
  ]);
  return { ...readDigestSettings(org.settings), groups, adminsConnected, telegramReady: !!telegramConfig(), timeZone: rollupTimeZone() };
}

/** GET /api/billing/digest — administrators. */
export async function GET() {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  return NextResponse.json(await view(session.organizationId));
}

/** PUT /api/billing/digest — administrators: turn the daily summary on or off, its time and who gets it. */
export async function PUT(request: Request) {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const parsed = digestSettingsSchema.strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });
  const next = parsed.data;
  if (next.groupIds.length) {
    const known = await prisma.nmsTelegramChat.count({ where: { organizationId: session.organizationId, id: { in: next.groupIds } } });
    if (known !== next.groupIds.length) return NextResponse.json({ error: "Choose groups linked to this organization." }, { status: 400 });
  }
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  await prisma.$transaction([
    prisma.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), billingDigest: next } as Prisma.InputJsonValue } }),
    prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "BILLING_DIGEST_SAVED", entityType: "Organization", entityId: session.organizationId,
      details: { label: next.enabled ? `Daily billing summary on at ${next.at}` : "Daily billing summary off", from: readDigestSettings(org.settings), to: next } } }),
  ]);
  return NextResponse.json(await view(session.organizationId));
}

/** POST /api/billing/digest — administrators: send yesterday's summary now, to the saved recipients. */
export async function POST() {
  const { session, response } = await requireBilling("manage");
  if (!session) return response;
  const r = await sendDigest(session.organizationId);
  if (!r.sent) return NextResponse.json({ error: r.error ?? "Not sent." }, { status: 400 });
  return NextResponse.json({ sent: r.sent, failed: r.failed });
}
