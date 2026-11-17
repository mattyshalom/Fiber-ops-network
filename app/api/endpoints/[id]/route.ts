import { TerminationType } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, forbidden, forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const terminationTypes = Object.values(TerminationType);
const bodySchema = z.object({
  assetId: z.uuid().nullable().optional(),
  terminationType: z.enum(terminationTypes).nullable().optional(),
}).refine((value) => value.assetId !== undefined || value.terminationType !== undefined, "Provide a box location or termination equipment type.");

// Records which box a strand end terminates in (or clears it), and what equipment it lands on.
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const { id } = await context.params;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !z.uuid().safeParse(id).success) return NextResponse.json({ error: "Choose a box, clear the location, or provide a valid termination type." }, { status: 400 });
  const { assetId, terminationType } = parsed.data;
  // Location changes stay admin-only; termination equipment is part of planner splice documentation.
  if (assetId !== undefined && !isAdminRole(session.role)) return forbiddenAdmin();
  if (assetId === undefined && !canEditTopology(session.role)) return forbidden();

  let targetBox: { code: string; name: string } | null = null;
  if (assetId) {
    targetBox = await prisma.asset.findFirst({
      where: { id: assetId, organizationId: session.organizationId, type: { not: "CABLE" } },
      select: { code: true, name: true },
    });
    if (!targetBox) return NextResponse.json({ error: "Box not found in this organization." }, { status: 404 });
  }
  const result = await prisma.$transaction(async (tx) => {
    const endpoint = await tx.fiberEndpoint.findFirst({
      where: { id, organizationId: session.organizationId },
      include: {
        asset: { select: { code: true, name: true } },
        strand: { include: { cable: { select: { code: true } } } },
      },
    });
    if (!endpoint) return false;
    const updated = await tx.fiberEndpoint.updateMany({
      where: { id, organizationId: session.organizationId },
      data: {
        ...(assetId !== undefined ? { assetId } : {}),
        ...(terminationType !== undefined ? { terminationType } : {}),
      },
    });
    if (!updated.count) return false;
    const label = `${endpoint.strand.cable.code} · F${String(endpoint.strand.number).padStart(2, "0")} · end ${endpoint.end}`;
    const oldLocation = endpoint.asset ? `${endpoint.asset.code} · ${endpoint.asset.name}` : "Unlocated";
    const newLocation = targetBox ? `${targetBox.code} · ${targetBox.name}` : "Unlocated";
    const changes: Record<string, { from: string; to: string }> = {};
    if (assetId !== undefined) changes.location = { from: oldLocation, to: newLocation };
    if (terminationType !== undefined) {
      changes.terminationEquipment = { from: endpoint.terminationType ?? "Not recorded", to: terminationType ?? "Not recorded" };
    }
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: assetId !== undefined ? "STRAND_END_LOCATED" : "STRAND_END_TERMINATION_RECORDED",
        entityType: "FiberEndpoint",
        entityId: id,
        details: {
          label,
          searchText: `${label} ${oldLocation} ${newLocation} ${endpoint.terminationType ?? ""} ${terminationType ?? ""}`,
          changes,
          assetId,
          terminationType,
        },
      },
    });
    return true;
  });
  if (!result) return NextResponse.json({ error: "Strand end not found." }, { status: 404 });
  return NextResponse.json({ id, assetId, terminationType });
}
