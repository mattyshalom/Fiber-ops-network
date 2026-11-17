import { NextResponse } from "next/server";
import { z } from "zod";
import { canManagePop, canWaiveGate, forbidden, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { canTransitionReadiness, isPopProfileComplete } from "@/lib/pop";
import { AUDIT } from "@/lib/audit-events";

const schema = z.object({
  targetStatus: z.string(),
  reason: z.string().trim().optional().nullable(),
  version: z.number().int().positive(),
  waiveEquipmentRequirement: z.boolean().optional(),
});

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManagePop(session.role)) return forbidden();
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid.", issues: parsed.error.issues }, { status: 400 });
  const { targetStatus, reason, version } = parsed.data;
  const asset = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "POP" } });
  if (!asset) return NextResponse.json({ error: "POP not found." }, { status: 404 });
  if (asset.version !== version) return conflict(asset.version);

  if (targetStatus === "RETIRED") {
    if (!isAdminRole(session.role)) return NextResponse.json({ error: "Only administrators can retire a POP." }, { status: 403 });
    if (!reason) return NextResponse.json({ error: "Reason is required to retire a POP." }, { status: 400 });
  }
  if ((targetStatus === "DAMAGED" || (asset.status === "DAMAGED" && targetStatus !== "DAMAGED")) && !reason) {
    return NextResponse.json({ error: "Reason is required for this readiness change." }, { status: 400 });
  }

  const props = (asset.properties && typeof asset.properties === "object" ? asset.properties : {}) as Record<string, unknown>;
  const pop = (props.pop && typeof props.pop === "object" ? props.pop : {}) as Record<string, unknown>;
  const checklist = Array.isArray(pop.checklist) ? pop.checklist : [];

  let hasEquipment: boolean | undefined = undefined;
  let equipmentWaived = false;
  if (asset.status === "PLANNED" && targetStatus === "INSTALLED") {
    const childCount = await prisma.asset.count({
      where: {
        organizationId: session.organizationId,
        OR: [
          { properties: { path: ["popId"], equals: id } },
          { properties: { path: ["pop", "parentPopId"], equals: id } },
        ],
      } as never,
    }).catch(() => 0);
    const equipList = Array.isArray(pop.equipment) ? pop.equipment.length : 0;
    const equipmentPresent = childCount > 0 || equipList > 0;
    if (!equipmentPresent) {
      if (parsed.data.waiveEquipmentRequirement) {
        if (!canWaiveGate(session.role)) return NextResponse.json({ error: "Equipment waiver requires admin or network planner role." }, { status: 403 });
        if (!reason) return NextResponse.json({ error: "Reason is required to waive equipment requirement." }, { status: 400 });
        equipmentWaived = true;
        hasEquipment = true; // waived
      } else {
        hasEquipment = false;
      }
    } else {
      hasEquipment = true;
    }
  }

  const profileComplete = isPopProfileComplete({
    ...pop,
    siteCode: (pop.siteCode as string | undefined) ?? asset.code,
    siteName: (pop.siteName as string | undefined) ?? asset.name,
    ownership: (pop.ownership as string | undefined) ?? (asset as { ownership?: string }).ownership,
    regionId: (pop.regionId as string | null | undefined) ?? (asset as { regionId?: string | null }).regionId,
    coordinates: (pop.coordinates as { lat: number; lng: number } | undefined) ?? (((asset.geometry as { coordinates?: [number, number] } | null)?.coordinates) ? { lat: (asset.geometry as { coordinates: [number, number] }).coordinates[1], lng: (asset.geometry as { coordinates: [number, number] }).coordinates[0] } : undefined),
  });

  const t = canTransitionReadiness(asset.status, targetStatus as "PLANNED" | "INSTALLED" | "COMMISSIONED" | "DAMAGED" | "RETIRED", checklist as never[], { profileComplete, hasEquipment });
  if (!t.ok) return NextResponse.json({ error: t.reason || "Invalid readiness transition." }, { status: 400 });

  const action = targetStatus === "RETIRED" ? AUDIT.POP_RETIRED : AUDIT.POP_READINESS_CHANGED;
  const updated = await prisma.$transaction(async (tx) => {
    const a = await tx.asset.update({ where: { id }, data: { status: targetStatus as never, version: { increment: 1 } } });
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action,
        entityType: "Asset",
        entityId: id,
        details: { from: asset.status, to: targetStatus, reason: reason ?? null, equipmentWaived },
      },
    });
    return a;
  });
  return NextResponse.json(updated);
}