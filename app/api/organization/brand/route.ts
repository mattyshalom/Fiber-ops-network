import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { BRAND_KEYS, BRAND_PRESETS, brandOf } from "@/lib/brand";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

/**
 * The organization's brand colour (2026-11-30).
 *   GET                      the current preset and all presets
 *   PUT { brandColor }       administrators: the staff app and the customers' pages follow it
 */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
  return NextResponse.json({ current: brandOf(org.settings).key, presets: BRAND_PRESETS.map(({ key, label, brand, strong }) => ({ key, label, brand, strong })) });
}

const schema = z.object({ brandColor: z.enum(BRAND_KEYS) }).strict();

export async function PUT(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return NextResponse.json({ error: "Only administrators change the brand colour." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose one of the colours offered." }, { status: 400 });
  await prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    const before = brandOf(org.settings);
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: { ...((org.settings as Record<string, unknown>) ?? {}), brandColor: parsed.data.brandColor } as Prisma.InputJsonValue } });
    const after = BRAND_PRESETS.find((p) => p.key === parsed.data.brandColor)!;
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "ORGANIZATION_BRAND_COLOR", entityType: "Organization", entityId: session.organizationId,
      details: { label: `Brand colour ${before.label} → ${after.label}`, from: before.key, to: after.key } } });
  });
  return NextResponse.json({ ok: true });
}
