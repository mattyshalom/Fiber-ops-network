import { NextResponse } from "next/server";
import { z } from "zod";
import { canManagePop, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { mergeTopLevelProperties } from "@/lib/properties-merge";
import { AUDIT } from "@/lib/audit-events";

const popProfileSchema = z.object({
  siteCode: z.string().trim().min(1).max(80).optional(),
  siteName: z.string().trim().min(1).max(160).optional(),
  regionId: z.string().uuid().nullable().optional(),
  address: z.string().trim().max(500).optional().nullable(),
  coordinates: z.object({ lat: z.number(), lng: z.number() }).optional(),
  siteType: z.enum(["PRIMARY_POP", "SECONDARY_POP", "EDGE_POP", "CABINET"]).optional(),
  ownership: z.enum(["OWNED", "LEASED", "PARTNER", "UNKNOWN"]).optional(),
  powerSource: z.enum(["GRID", "SOLAR", "GENERATOR", "UPS", "HYBRID", "UNKNOWN"]).optional().nullable(),
  powerCapacityKva: z.number().nonnegative().optional().nullable(),
  powerDrawKva: z.number().nonnegative().optional().nullable(),
  powerDrawSource: z.enum(["DERIVED", "MANUAL"]).optional().nullable(),
  floorAreaSqm: z.number().nonnegative().optional().nullable(),
  accessNotes: z.string().trim().max(2000).optional().nullable(),
  contactPerson: z.string().trim().max(160).optional().nullable(),
  contactPhone: z.string().trim().max(80).optional().nullable(),
  capacity: z.record(z.string(), z.unknown()).optional(),
  checklistTemplateId: z.string().trim().max(120).optional(),
  checklistTemplateVersion: z.number().int().positive().optional(),
  needsReview: z.boolean().optional(),
}).passthrough();

const updateSchema = z.object({
  code: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  geometry: z.object({ type: z.literal("Point"), coordinates: z.tuple([z.number(), z.number()]) }).optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
  pop: popProfileSchema.optional(),
  projectId: z.string().uuid().nullable().optional(),
  version: z.number().int().positive(),
});

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Version conflict.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const asset = await prisma.asset.findFirst({
    where: { id, organizationId: session.organizationId, type: "POP" },
    include: { project: { select: { id: true, name: true, code: true } } },
  });
  if (!asset) return NextResponse.json({ error: "POP not found." }, { status: 404 });
  return NextResponse.json(asset);
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManagePop(session.role)) return forbidden();
  const parsed = updateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid update.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  const asset = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "POP" } });
  if (!asset) return NextResponse.json({ error: "POP not found." }, { status: 404 });
  if (asset.version !== input.version) return conflict(asset.version);

  if (input.projectId) {
    const p = await prisma.project.findFirst({ where: { id: input.projectId, organizationId: session.organizationId } });
    if (!p) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const existingProps = (asset.properties && typeof asset.properties === "object" ? asset.properties : {}) as Record<string, unknown>;
  let nextProps = existingProps;
  const patch: Record<string, unknown> = { ...(input.properties ?? {}) };
  if (input.pop) patch.pop = input.pop;
  if (Object.keys(patch).length) {
    nextProps = mergeTopLevelProperties(existingProps, patch);
  }
  if (Object.keys(patch).length || input.code || input.name || input.geometry) {
    const nextRec = nextProps as Record<string, unknown>;
    const existingRec = existingProps as Record<string, unknown>;
    const pop = (nextRec.pop && typeof nextRec.pop === "object") ? (nextRec.pop as Record<string, unknown>) : (existingRec.pop && typeof existingRec.pop === "object" ? (existingRec.pop as Record<string, unknown>) : {});
    const geom = asset.geometry as { coordinates?: [number, number] } | null;
    const coords = input.geometry ? { lat: input.geometry.coordinates[1], lng: input.geometry.coordinates[0] } : (pop.coordinates as { lat: number; lng: number } | undefined) ?? (geom?.coordinates ? { lat: geom.coordinates[1], lng: geom.coordinates[0] } : undefined);
    nextRec.pop = {
      ...pop,
      siteCode: input.code ?? pop.siteCode ?? asset.code,
      siteName: input.name ?? pop.siteName ?? asset.name,
      ...(coords ? { coordinates: coords } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    };
    nextProps = nextRec;
  }

  const updated = await prisma.$transaction(async (tx) => {
    const a = await tx.asset.update({
      where: { id },
      data: {
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.geometry !== undefined ? { geometry: input.geometry as object } : {}),
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        properties: nextProps as object,
        version: { increment: 1 },
      },
    });
    await tx.auditEvent.create({
      data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.POP_PROFILE_UPDATED, entityType: "Asset", entityId: id, details: { code: a.code, name: a.name } },
    });
    return a;
  });
  return NextResponse.json(updated);
}