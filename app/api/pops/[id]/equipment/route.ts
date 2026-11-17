import { NextResponse } from "next/server";
import { z } from "zod";
import { canManagePop, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";
import { mergeTopLevelProperties } from "@/lib/properties-merge";

const createSchema = z.object({
  code: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(160),
  type: z.string().trim().min(1).max(40).default("OTHER"),
  equipmentType: z.string().trim().min(1).max(40).optional(),
  status: z.enum(["PLANNED", "INSTALLED", "COMMISSIONED", "DAMAGED", "RETIRED"]).default("PLANNED"),
  properties: z.record(z.string(), z.unknown()).default({}),
});

const linkSchema = z.object({
  action: z.literal("link"),
  assetId: z.string().uuid(),
});

function linkedToPop(assetProps: unknown, popId: string): boolean {
  const p = (assetProps && typeof assetProps === "object" ? assetProps : {}) as Record<string, unknown>;
  const pop = (p.pop && typeof p.pop === "object" ? p.pop : {}) as Record<string, unknown>;
  return p.popId === popId || pop.parentPopId === popId;
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const popAsset = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "POP" }, select: { id: true } });
  if (!popAsset) return NextResponse.json({ error: "POP not found." }, { status: 404 });

  let equipment: Array<{ id: string; code: string; name: string; type: string; status: string; properties: unknown; version: number }> = [];
  try {
    equipment = await prisma.asset.findMany({
      where: {
        organizationId: session.organizationId,
        id: { not: id },
        OR: [
          { properties: { path: ["popId"], equals: id } as object },
          { properties: { path: ["pop", "parentPopId"], equals: id } as object },
        ],
      },
      select: { id: true, code: true, name: true, type: true, status: true, properties: true, version: true },
      orderBy: { createdAt: "asc" },
    });
  } catch {
    const all = await prisma.asset.findMany({ where: { organizationId: session.organizationId, id: { not: id } }, select: { id: true, code: true, name: true, type: true, status: true, properties: true, version: true } });
    equipment = all.filter((a) => linkedToPop(a.properties, id));
  }
  return NextResponse.json({ popId: id, equipment });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManagePop(session.role)) return forbidden();
  const body = await req.json().catch(() => null);
  const popAsset = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "POP" }, select: { id: true, geometry: true, projectId: true } });
  if (!popAsset) return NextResponse.json({ error: "POP not found." }, { status: 404 });

  if (body?.action === "link") {
    const parsed = linkSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Invalid link request.", issues: parsed.error.issues }, { status: 400 });
    const target = await prisma.asset.findFirst({ where: { id: parsed.data.assetId, organizationId: session.organizationId } });
    if (!target) return NextResponse.json({ error: "Asset not found." }, { status: 404 });
    if (target.id === id) return NextResponse.json({ error: "Cannot link POP to itself." }, { status: 400 });
    const merged = mergeTopLevelProperties((target.properties as Record<string, unknown>) ?? {}, { popId: id, pop: { parentPopId: id } });
    const updated = await prisma.$transaction(async (tx) => {
      const a = await tx.asset.update({ where: { id: target.id }, data: { properties: merged as object, version: { increment: 1 } } });
      await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.POP_PROFILE_UPDATED, entityType: "Asset", entityId: id, details: { linkedEquipmentAssetId: target.id, linkedCode: target.code, linkedType: target.type } } });
      return a;
    });
    return NextResponse.json({ linked: updated }, { status: 200 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid equipment details.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  const requestedType = (input.equipmentType ?? input.type).toUpperCase();
  const managed = new Set(["RACK", "ODF", "ROUTER", "SWITCH", "POWER", "OTHER"]);
  const equipmentType = managed.has(requestedType) ? requestedType : "OTHER";
  // Store requested equipment type in properties; use a valid AssetType for DB row.
  const dbType = equipmentType === "ODF" ? "ODF" : equipmentType === "RACK" ? "TERMINAL" : equipmentType === "ROUTER" || equipmentType === "SWITCH" || equipmentType === "POWER" ? "TERMINAL" : "TERMINAL";
  const baseProps = (input.properties && typeof input.properties === "object") ? input.properties as Record<string, unknown> : {};
  const props = mergeTopLevelProperties(baseProps, { popId: id, pop: { parentPopId: id }, equipmentType });

  try {
    const created = await prisma.$transaction(async (tx) => {
      const asset = await tx.asset.create({
        data: {
          organizationId: session.organizationId,
          projectId: popAsset.projectId ?? null,
          code: input.code,
          name: input.name,
          type: dbType as never,
          status: input.status as never,
          geometry: popAsset.geometry as never,
          properties: props as object,
        },
      });
      await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.POP_PROFILE_UPDATED, entityType: "Asset", entityId: id, details: { createdEquipmentAssetId: asset.id, code: asset.code, name: asset.name, equipmentType, storedAssetType: asset.type } } });
      return asset;
    });
    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed to create equipment asset." }, { status: 400 });
  }
}
