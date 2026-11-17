import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canManagePop, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";
import { assetRegionFilter, defaultChecklistInstance, POP_SITE_TYPES } from "@/lib/pop";

const popSchema = z.object({
  code: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(160),
  regionId: z.string().uuid().nullable().optional(),
  geometry: z.object({ type: z.literal("Point"), coordinates: z.tuple([z.number(), z.number()]) }),
  properties: z.record(z.string(), z.unknown()).default({}),
  projectId: z.string().uuid().nullable().optional(),
});

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const url = new URL(request.url);
  const readiness = url.searchParams.get("readiness") || url.searchParams.get("status");
  const regionId = url.searchParams.get("regionId");
  const search = (url.searchParams.get("search") || "").trim();
  const page = Math.max(1, Number(url.searchParams.get("page") || "1"));
  const limitRaw = Number(url.searchParams.get("limit") || "0");
  const limit = limitRaw > 0 ? Math.min(200, limitRaw) : 0;

  const where: Prisma.AssetWhereInput = { organizationId: session.organizationId, type: "POP" };
  if (readiness && readiness !== "ALL") where.status = readiness as Prisma.AssetWhereInput["status"];
  if (regionId) where.AND = [assetRegionFilter(regionId)];
  if (search) {
    where.OR = [
      { code: { contains: search, mode: "insensitive" } },
      { name: { contains: search, mode: "insensitive" } },
    ];
  }

  const [assets, total] = await Promise.all([
    prisma.asset.findMany({
      where,
      include: { project: { select: { id: true, name: true, code: true } } },
      orderBy: { createdAt: "asc" },
      ...(limit ? { skip: (page - 1) * limit, take: limit } : {}),
    }),
    prisma.asset.count({ where }),
  ]);

  if (limit) {
    return NextResponse.json({ items: assets, page, limit, total });
  }
  return NextResponse.json(assets);
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManagePop(session.role)) return forbidden();
  const parsed = popSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid POP details.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  if (input.projectId) {
    const p = await prisma.project.findFirst({ where: { id: input.projectId, organizationId: session.organizationId } });
    if (!p) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  const rawProps = (input.properties ?? {}) as Record<string, unknown>;
  const rawSiteType = rawProps.siteType as string | undefined;
  const siteType = rawSiteType && (POP_SITE_TYPES as readonly string[]).includes(rawSiteType) ? rawSiteType : "SECONDARY_POP";
  const coords = input.geometry.coordinates;
  const existingChecklist = Array.isArray(rawProps.checklist) ? rawProps.checklist : null;
  const popProfile = {
    ...rawProps,
    siteCode: input.code,
    siteName: input.name,
    regionId: input.regionId ?? null,
    siteType,
    needsReview: !rawSiteType,
    coordinates: { lat: coords[1], lng: coords[0] },
    checklist: existingChecklist && existingChecklist.length ? existingChecklist : defaultChecklistInstance(),
    checklistTemplateId: (rawProps.checklistTemplateId as string | undefined) ?? "default",
    checklistTemplateVersion: (rawProps.checklistTemplateVersion as number | undefined) ?? 1,
    capacity: (rawProps.capacity && typeof rawProps.capacity === "object" ? rawProps.capacity : {}),
  };
  const created = await prisma.$transaction(async (tx) => {
    const asset = await tx.asset.create({
      data: {
        organizationId: session.organizationId,
        projectId: input.projectId ?? null,
        code: input.code,
        name: input.name,
        type: "POP",
        status: "PLANNED",
        geometry: input.geometry as object,
        properties: { ...rawProps, pop: popProfile } as object,
      },
    });
    await tx.auditEvent.create({
      data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.POP_CREATED, entityType: "Asset", entityId: asset.id, details: { code: asset.code, name: asset.name } },
    });
    return asset;
  });
  return NextResponse.json(created, { status: 201 });
}