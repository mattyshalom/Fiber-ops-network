import { AssetStatus, Ownership, Prisma } from "@prisma/client";
import { recordCableEnds } from "@/lib/cable-ends";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, canFieldMap, forbidden, forbiddenAdmin, isAdminRole, isFieldMapBoxType, requireSession } from "@/lib/api";
import { mergeTopLevelProperties } from "@/lib/properties-merge";
import { prisma } from "@/lib/prisma";

// Admins manage every asset; planners may correct assets that are still only planned.
async function canChangeAsset(session: { role: string; organizationId: string }, id: string) {
  if (isAdminRole(session.role)) return true;
  if (!canEditTopology(session.role)) return false;
  const asset = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId }, select: { status: true } });
  return asset?.status === AssetStatus.PLANNED;
}

function denyAssetChange(role: string) {
  if (canEditTopology(role)) {
    return NextResponse.json({ error: "Planners can only edit or delete assets that are still planned. Ask an administrator to change operational assets." }, { status: 403 });
  }
  return forbidden();
}

function conflict(currentVersion: number) {
  return NextResponse.json({ error: "Asset changed or was removed. Reload before editing.", code: "VERSION_CONFLICT", currentVersion }, { status: 409 });
}

const position = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const polygonRing = z.array(position).min(4).max(5000).refine((ring) => {
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}, "Polygon rings must be closed.");
const geometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Point"), coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]) }),
  z.object({ type: z.literal("LineString"), coordinates: z.array(position).min(2).max(5000) }),
  z.object({ type: z.literal("Polygon"), coordinates: z.array(polygonRing).min(1).max(100) }),
]);
const updateSchema = z.object({
  code: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  projectId: z.uuid().nullable().optional(),
  status: z.nativeEnum(AssetStatus).optional(),
  ownership: z.nativeEnum(Ownership).optional(),
  geometry: geometry.optional(),
  properties: z.record(z.string(), z.unknown()).optional().refine(
    (value) => value === undefined || value.color === undefined || (typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)),
    "color must be a #rrggbb hex value.",
  ),
  version: z.number().int().positive(),
}).refine((value) => Object.keys(value).some((key) => key !== "version"), "Provide at least one asset field to update.");

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Asset not found." }, { status: 404 });
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  // Field mapping engineers may only move a box (FDT, FAT, closure, terminal) to where it really is.
  if (!canEditTopology(session.role) && canFieldMap(session.role, session.fieldMapper)) {
    const box = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId }, select: { type: true } });
    if (!box) return NextResponse.json({ error: "Asset not found." }, { status: 404 });
    const onlyPosition = parsed.success && parsed.data.geometry?.type === "Point" && Object.keys(parsed.data).every((key) => key === "geometry" || key === "version");
    if (!isFieldMapBoxType(box.type) || !onlyPosition) {
      return NextResponse.json({ error: "Field mapping can move FDTs, FATs, closures and terminals to their real position. Other changes need a planner or an administrator." }, { status: 403 });
    }
  } else if (!(await canChangeAsset(session, id))) return denyAssetChange(session.role);
  if (!parsed.success) return NextResponse.json({ error: "Update details are invalid.", issues: parsed.error.issues }, { status: 400 });
  if (!isAdminRole(session.role) && parsed.data.status !== undefined) return forbiddenAdmin();

  const { version, ...input } = parsed.data;

  if (input.projectId) {
    const project = await prisma.project.findFirst({ where: { id: input.projectId, organizationId: session.organizationId }, select: { id: true } });
    if (!project) return NextResponse.json({ error: "Project not found in this organization." }, { status: 404 });
  }

  try {
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.asset.findFirst({
        where: { id, organizationId: session.organizationId },
        select: { id: true, code: true, name: true, type: true, status: true, ownership: true, projectId: true, properties: true, version: true },
      });
      if (!existing) return { kind: "NOT_FOUND" as const };
      if (existing.version !== version) return { kind: "CONFLICT" as const, currentVersion: existing.version };

      const data: Prisma.AssetUpdateManyMutationInput = { version: { increment: 1 } };
      if (input.code !== undefined) data.code = input.code;
      if (input.name !== undefined) data.name = input.name;
      if (input.status !== undefined) data.status = input.status;
      if (input.ownership !== undefined) data.ownership = input.ownership;
      if (input.geometry !== undefined) data.geometry = input.geometry as Prisma.InputJsonValue;
      if (input.properties !== undefined) {
        const merged = mergeTopLevelProperties(existing.properties as Record<string, unknown> | null, input.properties);
        data.properties = merged as Prisma.InputJsonValue;
      }

      const result = await tx.asset.updateMany({ where: { id, organizationId: session.organizationId, version }, data });
      if (!result.count) {
        const cur = await tx.asset.findFirst({ where: { id, organizationId: session.organizationId }, select: { version: true } });
        return cur ? { kind: "CONFLICT" as const, currentVersion: cur.version } : { kind: "NOT_FOUND" as const };
      }
      // A cable redrawn onto boxes: fill in strand ends that have no location yet.
      if (input.geometry !== undefined && existing.type === "CABLE") await recordCableEnds(tx, session.organizationId, id);
      if (input.projectId !== undefined) {
        await tx.asset.update({
          where: { id },
          data: { project: input.projectId ? { connect: { id: input.projectId } } : { disconnect: true } },
        });
      }
      const changes: Record<string, { from: string | number | null; to: string | number | null }> = {};
      const nextCode = input.code ?? existing.code;
      const nextName = input.name ?? existing.name;
      if (nextCode !== existing.code) changes.code = { from: existing.code, to: nextCode };
      if (nextName !== existing.name) changes.name = { from: existing.name, to: nextName };
      if (input.status !== undefined && input.status !== existing.status) changes.status = { from: existing.status, to: input.status };
      if (input.ownership !== undefined && input.ownership !== existing.ownership) changes.ownership = { from: existing.ownership, to: input.ownership };
      if (input.projectId !== undefined && input.projectId !== existing.projectId) changes.project = { from: existing.projectId, to: input.projectId };
      if (input.geometry !== undefined) changes.geometry = { from: "previous geometry", to: "updated geometry" };
      if (input.properties !== undefined) changes.properties = { from: "previous properties", to: "merged properties" };
      const label = `${nextCode} · ${nextName}`;
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "ASSET_UPDATED",
          entityType: "Asset",
          entityId: id,
          details: { label, searchText: `${label} ${existing.type} ${JSON.stringify(changes)}`, changes },
        },
      });
      const asset = await tx.asset.findFirst({ where: { id, organizationId: session.organizationId } });
      return { kind: "OK" as const, asset };
    });
    if (updated.kind === "NOT_FOUND") return NextResponse.json({ error: "Asset not found." }, { status: 404 });
    if (updated.kind === "CONFLICT") return conflict(updated.currentVersion ?? 0);
    return NextResponse.json(updated.asset);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "An asset with that identifier already exists in this organization." }, { status: 409 });
    }
    throw error;
  }
}

const deleteSchema = z.object({ version: z.number().int().positive() });

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Asset not found." }, { status: 404 });
  if (!(await canChangeAsset(session, id))) return denyAssetChange(session.role);
  const parsed = deleteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Reload the asset before deleting it." }, { status: 400 });

  let result: { kind: "NOT_FOUND" | "CONFLICT" | "STATUS" | "LINKED" | "DELETED"; currentVersion?: number };
  try {
    result = await prisma.$transaction(async (tx) => {
      const asset = await tx.asset.findFirst({
        where: { id, organizationId: session.organizationId },
        include: { _count: { select: { terminations: true, splices: true, ports: true, splitters: true, surveys: true, incidents: true, serviceIncidents: true } } },
      });
      if (!asset) return { kind: "NOT_FOUND" as const };
      if (asset.version !== parsed.data.version) return { kind: "CONFLICT" as const, currentVersion: asset.version };
      if (asset.status !== AssetStatus.PLANNED && asset.status !== AssetStatus.RETIRED) return { kind: "STATUS" as const };

      const hasDirectRelations = asset._count.terminations > 0 || asset._count.splices > 0
        || asset._count.ports > 0 || asset._count.splitters > 0 || asset._count.surveys > 0
        || asset._count.incidents > 0 || asset._count.serviceIncidents > 0;
      const hasStrandRelations = asset.type === "CABLE" && Boolean(await tx.fiberStrand.findFirst({
        where: {
          cableId: id,
          OR: [
            { ports: { some: {} } },
            { dropPorts: { some: {} } },
            { endpoints: { some: { assetId: { not: null } } } },
            { endpoints: { some: { customerId: { not: null } } } },
            { endpoints: { some: { connectionA: { some: {} } } } },
            { endpoints: { some: { connectionB: { some: {} } } } },
            { endpoints: { some: { splitterInput: { some: {} } } } },
            { endpoints: { some: { splitterOutput: { some: {} } } } },
            { endpoints: { some: { splitterReservations: { some: {} } } } },
          ],
        },
        select: { id: true },
      }));
      if (hasDirectRelations || hasStrandRelations) return { kind: "LINKED" as const };

      const deleted = await tx.asset.deleteMany({
        where: { id, organizationId: session.organizationId, version: parsed.data.version, status: { in: [AssetStatus.PLANNED, AssetStatus.RETIRED] } },
      });
      if (!deleted.count) {
        const cur = await tx.asset.findFirst({ where: { id, organizationId: session.organizationId }, select: { version: true } });
        return cur ? { kind: "CONFLICT" as const, currentVersion: cur.version } : { kind: "NOT_FOUND" as const };
      }
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "ASSET_DELETED",
          entityType: "Asset",
          entityId: id,
          details: {
            label: `${asset.code} · ${asset.name}`,
            searchText: `${asset.code} ${asset.name} ${asset.type}`,
            code: asset.code,
            name: asset.name,
            type: asset.type,
          },
        },
      });
      return { kind: "DELETED" as const };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2003" || error.code === "P2034")) {
      return NextResponse.json({ error: "The asset gained a linked record while deletion was in progress. Reload and try again after preserving or removing the dependency." }, { status: 409 });
    }
    throw error;
  }

  if (result.kind === "NOT_FOUND") return NextResponse.json({ error: "Asset not found." }, { status: 404 });
  if (result.kind === "CONFLICT") return NextResponse.json({ error: "Asset changed. Reload before deleting it.", code: "VERSION_CONFLICT", currentVersion: result.currentVersion }, { status: 409 });
  if (result.kind === "STATUS") return NextResponse.json({ error: "Only planned or retired assets can be deleted. Retire an operational asset to preserve its history." }, { status: 409 });
  if (result.kind === "LINKED") return NextResponse.json({ error: "This asset has linked fiber records or history and cannot be deleted. Retire it to preserve the network trace." }, { status: 409 });
  return NextResponse.json({ id, deleted: true });
}