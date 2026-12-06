import { AssetStatus, Prisma } from "@prisma/client";
import { recordCableEnds } from "@/lib/cable-ends";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, canFieldMap, forbidden, isFieldMapBoxType, requireSession } from "@/lib/api";
import { tubeNumberForStrand } from "@/lib/cable";
import { assetRegionFilter } from "@/lib/pop";
import { prisma } from "@/lib/prisma";

const assetStatusEnum = ["PLANNED", "INSTALLED", "COMMISSIONED", "DAMAGED", "RETIRED"] as const;
const ownershipEnum = ["OWNED", "LEASED", "PARTNER", "UNKNOWN"] as const;

const position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const polygonRing = z.array(position).min(4).max(5000).refine((ring) => {
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}, "Polygon rings must be closed.");
const geometrySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Point"), coordinates: position }),
  z.object({ type: z.literal("LineString"), coordinates: z.array(position).min(2).max(5000) }),
  z.object({ type: z.literal("Polygon"), coordinates: z.array(polygonRing).min(1).max(100) }),
]);
const assetSchema = z.object({
  code: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(160),
  type: z.string().trim().min(1).max(40),
  status: z.enum(assetStatusEnum).default("PLANNED"),
  ownership: z.enum(ownershipEnum).default("OWNED"),
  geometry: geometrySchema,
  properties: z.record(z.string(), z.unknown()).default({}).refine(
    (value) => value.color === undefined || (typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)),
    "color must be a #rrggbb hex value.",
  ),
  projectId: z.uuid().nullable().optional(),
  strandCount: z.number().int().min(1).max(1728).nullable().optional(),
  tubeCount: z.number().int().min(1).max(48).nullable().optional(),
});

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const url = new URL(request.url);
  const type = url.searchParams.get("type");
  const readiness = url.searchParams.get("readiness") || url.searchParams.get("status");
  const regionId = url.searchParams.get("regionId");
  const search = (url.searchParams.get("search") || "").trim();
  const page = Math.max(1, Number(url.searchParams.get("page") || "1"));
  const limitRaw = Number(url.searchParams.get("limit") || "0");
  const limit = limitRaw > 0 ? Math.min(200, limitRaw) : 0;

  const where: Prisma.AssetWhereInput = { organizationId: session.organizationId };
  if (type) where.type = type;
  if (readiness && readiness !== "ALL") {
    if (!(Object.values(AssetStatus) as string[]).includes(readiness)) return NextResponse.json({ error: "Unknown status filter." }, { status: 400 });
    where.status = readiness as AssetStatus;
  }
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

  if (limit) return NextResponse.json({ items: assets, page, limit, total });
  return NextResponse.json(assets);
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const fieldMapping = !canEditTopology(session.role) && canFieldMap(session.role, session.fieldMapper);
  if (!canEditTopology(session.role) && !fieldMapping) return forbidden();
  const parsed = assetSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Asset details are invalid.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  // Field mapping engineers add boxes they find or set in the field (planned or installed), as points.
  if (fieldMapping && (!isFieldMapBoxType(input.type) || input.geometry.type !== "Point" || (input.status !== "PLANNED" && input.status !== "INSTALLED"))) {
    return NextResponse.json({ error: "Field mapping adds FDTs, FATs, closures and terminals as planned or installed. Cables, PoPs and commissioning stay with planners and administrators." }, { status: 403 });
  }

  if (input.projectId) {
    const project = await prisma.project.findFirst({ where: { id: input.projectId, organizationId: session.organizationId } });
    if (!project) return NextResponse.json({ error: "Project not found in this organization." }, { status: 404 });
  }
  if (input.type === "CABLE" && !input.strandCount) {
    return NextResponse.json({ error: "A cable requires a strand count." }, { status: 400 });
  }
  if (input.type !== "CABLE" && input.strandCount) {
    return NextResponse.json({ error: "Only cable assets can have a strand count." }, { status: 400 });
  }
  if (input.type !== "CABLE" && input.tubeCount) {
    return NextResponse.json({ error: "Only cable assets can have a tube count." }, { status: 400 });
  }
  if (input.tubeCount && input.strandCount && input.tubeCount > input.strandCount) {
    return NextResponse.json({ error: "A cable cannot have more tubes than strands." }, { status: 400 });
  }

  try {
    const asset = await prisma.$transaction(async (tx) => {
      const created = await tx.asset.create({
        data: {
          organizationId: session.organizationId,
          projectId: input.projectId ?? null,
          code: input.code,
          name: input.name,
          type: input.type,
          status: input.status,
          ownership: input.ownership,
          geometry: input.geometry as Prisma.InputJsonValue,
          properties: {
            ...input.properties,
            ...(input.tubeCount ? { tubeCount: input.tubeCount } : {}),
          } as Prisma.InputJsonValue,
          strandCount: input.strandCount ?? null,
        },
      });
      if (input.type === "CABLE" && input.strandCount) {
        await tx.fiberStrand.createMany({
          data: Array.from({ length: input.strandCount }, (_, index) => ({
            organizationId: session.organizationId,
            cableId: created.id,
            number: index + 1,
            tubeNumber: input.tubeCount ? tubeNumberForStrand(index + 1, input.strandCount!, input.tubeCount) : null,
          })),
        });
        const strands = await tx.fiberStrand.findMany({ where: { cableId: created.id }, select: { id: true } });
        await tx.fiberEndpoint.createMany({
          data: strands.flatMap(({ id }) => [
            { organizationId: session.organizationId, strandId: id, end: "A" },
            { organizationId: session.organizationId, strandId: id, end: "B" },
          ]),
        });
        // Drawn snapped onto boxes: record where the strands end.
        await recordCableEnds(tx, session.organizationId, created.id);
      }
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "ASSET_CREATED",
          entityType: "Asset",
          entityId: created.id,
          details: {
            label: `${created.code} · ${created.name}`,
            searchText: `${created.code} ${created.name} ${created.type}`,
            code: created.code,
            name: created.name,
            type: created.type,
          },
        },
      });
      return created;
    });
    return NextResponse.json(asset, { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "An asset with that identifier already exists in this organization." }, { status: 409 });
    }
    throw error;
  }
}
