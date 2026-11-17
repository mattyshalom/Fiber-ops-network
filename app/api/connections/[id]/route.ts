import { ConnectionStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const updateSchema = z.object({
  status: z.enum([ConnectionStatus.COMMISSIONED, ConnectionStatus.RETIRED]).optional(),
  assetId: z.uuid().nullable().optional(),
}).refine((value) => value.status !== undefined || value.assetId !== undefined, "Provide a status or splice location to update.")
  .refine((value) => !(value.status !== undefined && value.assetId !== undefined), "Update splice location or status, not both.");

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Splice record not found." }, { status: 404 });
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Provide a valid splice location or status." }, { status: 400 });

  if (parsed.data.assetId !== undefined) {
    let targetBox: { code: string; name: string } | null = null;
    if (parsed.data.assetId) {
      targetBox = await prisma.asset.findFirst({
        where: { id: parsed.data.assetId, organizationId: session.organizationId, type: { in: ["POP", "FDT", "FAT", "CLOSURE", "TERMINAL"] } },
        select: { code: true, name: true },
      });
      if (!targetBox) return NextResponse.json({ error: "Choose a valid box in this organization." }, { status: 404 });
    }
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.fiberConnection.findFirst({
        where: { id, organizationId: session.organizationId, status: ConnectionStatus.PROPOSED },
        include: {
          asset: { select: { code: true, name: true } },
          endpointA: { include: { strand: { include: { cable: { select: { code: true } } } } } },
          endpointB: { include: { strand: { include: { cable: { select: { code: true } } } } } },
        },
      });
      if (!existing) return null;
      const result = await tx.fiberConnection.updateMany({
        where: { id, organizationId: session.organizationId, status: ConnectionStatus.PROPOSED },
        data: { assetId: parsed.data.assetId },
      });
      if (!result.count) return null;
      const label = `${endpointLabel(existing.endpointA)} ↔ ${endpointLabel(existing.endpointB)}`;
      const oldLocation = existing.asset ? `${existing.asset.code} · ${existing.asset.name}` : "Not recorded";
      const newLocation = targetBox ? `${targetBox.code} · ${targetBox.name}` : "Not recorded";
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "SPLICE_UPDATED",
          entityType: "FiberConnection",
          entityId: id,
          details: {
            label,
            searchText: `${label} ${oldLocation} ${newLocation}`,
            changes: { spliceLocation: { from: oldLocation, to: newLocation } },
            assetId: parsed.data.assetId,
          },
        },
      });
      return tx.fiberConnection.findFirst({ where: { id, organizationId: session.organizationId } });
    });
    if (!updated) return NextResponse.json({ error: "Only proposed splice records can be edited." }, { status: 409 });
    return NextResponse.json(updated);
  }

  const status = parsed.data.status;
  if (!status) return NextResponse.json({ error: "Choose commission or retire." }, { status: 400 });
  const updated = await prisma.$transaction(async (tx) => {
    const allowedStatuses = status === ConnectionStatus.COMMISSIONED
      ? [ConnectionStatus.PROPOSED]
      : [ConnectionStatus.PROPOSED, ConnectionStatus.COMMISSIONED];
    const existing = await tx.fiberConnection.findFirst({
      where: { id, organizationId: session.organizationId, status: { in: allowedStatuses } },
      include: {
        endpointA: { include: { strand: { include: { cable: { select: { code: true } } } } } },
        endpointB: { include: { strand: { include: { cable: { select: { code: true } } } } } },
      },
    });
    if (!existing) return false;
    const result = await tx.fiberConnection.updateMany({
      where: { id, organizationId: session.organizationId, status: { in: allowedStatuses } },
      data: { status },
    });
    if (!result.count) return false;
    const label = `${endpointLabel(existing.endpointA)} ↔ ${endpointLabel(existing.endpointB)}`;
    if (status === ConnectionStatus.RETIRED) {
      await tx.fiberConnectionEndpoint.deleteMany({ where: { connectionId: id, organizationId: session.organizationId } });
    }
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: status === ConnectionStatus.COMMISSIONED ? "SPLICE_COMMISSIONED" : "SPLICE_RETIRED",
        entityType: "FiberConnection",
        entityId: id,
        details: {
          label,
          searchText: `${label} ${existing.status} ${status}`,
          changes: { status: { from: existing.status, to: status } },
        },
      },
    });
    return tx.fiberConnection.findFirst({ where: { id, organizationId: session.organizationId } });
  });
  if (!updated) return NextResponse.json({ error: "Proposal not found or already reviewed." }, { status: 404 });
  return NextResponse.json(updated);
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Splice proposal not found." }, { status: 404 });

  const result = await prisma.$transaction(async (tx) => {
    const connection = await tx.fiberConnection.findFirst({
      where: { id, organizationId: session.organizationId },
      include: {
        asset: { select: { code: true, name: true } },
        endpointA: { include: { strand: { include: { cable: { select: { code: true } } } } } },
        endpointB: { include: { strand: { include: { cable: { select: { code: true } } } } } },
      },
    });
    if (!connection) return "NOT_FOUND" as const;
    if (connection.status !== "PROPOSED") return "HISTORY" as const;
    const deleted = await tx.fiberConnection.deleteMany({
      where: { id, organizationId: session.organizationId, status: ConnectionStatus.PROPOSED },
    });
    if (!deleted.count) return "HISTORY" as const;
    const label = `${endpointLabel(connection.endpointA)} ↔ ${endpointLabel(connection.endpointB)}`;
    const location = connection.asset ? `${connection.asset.code} · ${connection.asset.name}` : "Not recorded";
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "SPLICE_DELETED",
        entityType: "FiberConnection",
        entityId: id,
        details: { label, searchText: `${label} ${location}`, changes: { status: { from: "PROPOSED", to: "DELETED" } } },
      },
    });
    return "DELETED" as const;
  });
  if (result === "NOT_FOUND") return NextResponse.json({ error: "Splice proposal not found." }, { status: 404 });
  if (result === "HISTORY") return NextResponse.json({ error: "Reviewed splice records are preserved as network history and cannot be deleted." }, { status: 409 });
  return NextResponse.json({ id, deleted: true });
}

function endpointLabel(endpoint: { end: string; strand: { number: number; cable: { code: string } } }) {
  return `${endpoint.strand.cable.code} · F${String(endpoint.strand.number).padStart(2, "0")} · end ${endpoint.end}`;
}
