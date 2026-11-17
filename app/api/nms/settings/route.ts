import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { requireNms } from "@/lib/nms/api";
import { DEFAULT_THRESHOLDS, nmsSettingsSchema, readNmsSettings, thresholdsFor } from "@/lib/nms/settings";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/nms/settings — allowed management networks (any role can read them).
 * PUT /api/nms/settings { allowedNetworks?: [...], thresholds?: {...} } — administrators.
 *     Fields not sent are kept. thresholds are alarm limits (lib/nms/alarm-rules.ts).
 * Devices outside these networks are refused when added and skipped by the poller.
 */
export async function GET() {
  const { session, response } = await requireNms("view");
  if (!session) return response;
  const organization = await prisma.organization.findUnique({ where: { id: session.organizationId }, select: { settings: true } });
  const settings = readNmsSettings(organization?.settings);
  return NextResponse.json({ ...settings, thresholds: thresholdsFor(settings), defaultThresholds: DEFAULT_THRESHOLDS });
}

export async function PUT(request: Request) {
  const { session, response } = await requireNms("manage");
  if (!session) return response;
  const parsed = nmsSettingsSchema.partial().strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid settings." }, { status: 400 });

  const saved = await prisma.$transaction(async (tx) => {
    const organization = await tx.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    const before = readNmsSettings(organization.settings);
    const merged = { ...before, ...parsed.data, ...(parsed.data.thresholds ? { thresholds: { ...(before.thresholds ?? {}), ...parsed.data.thresholds } } : {}) };
    const settings = { ...((organization.settings as Record<string, unknown> | null) ?? {}), nms: merged };
    await tx.organization.update({ where: { id: session.organizationId }, data: { settings: settings as Prisma.InputJsonObject } });
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId, actorId: session.id, action: AUDIT.NMS_SETTINGS_UPDATED, entityType: "Organization", entityId: session.organizationId,
        details: { label: `Monitoring settings: networks ${merged.allowedNetworks.join(", ") || "none"}${parsed.data.thresholds ? "; alarm limits changed" : ""}`, before, after: merged } as Prisma.InputJsonObject,
      },
    });
    return merged;
  });
  return NextResponse.json({ ...saved, thresholds: thresholdsFor(saved), defaultThresholds: DEFAULT_THRESHOLDS });
}
