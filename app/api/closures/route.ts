import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canManagePop, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { AUDIT } from "@/lib/audit-events";
import { normalizeClosureProfile } from "@/lib/closure";

const closureSchema = z.object({
  code: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(160),
  geometry: z.object({ type: z.literal("Point"), coordinates: z.tuple([z.number(), z.number()]) }),
  properties: z.record(z.string(), z.unknown()).default({}),
  projectId: z.string().uuid().nullable().optional(),
});

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const assets = await prisma.asset.findMany({
    where: { organizationId: session.organizationId, type: "CLOSURE" },
    include: { project: { select: { id: true, name: true, code: true } } },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json(assets);
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManagePop(session.role)) return forbidden();
  const parsed = closureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid closure details.", issues: parsed.error.issues }, { status: 400 });
  const input = parsed.data;
  if (input.projectId) {
    const p = await prisma.project.findFirst({ where: { id: input.projectId, organizationId: session.organizationId } });
    if (!p) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  const closureProfile = normalizeClosureProfile(input.properties);
  const created = await prisma.$transaction(async (tx) => {
    const asset = await tx.asset.create({
      data: {
        organizationId: session.organizationId,
        projectId: input.projectId ?? null,
        code: input.code,
        name: input.name,
        type: "CLOSURE",
        status: "PLANNED",
        geometry: input.geometry,
        properties: { ...input.properties, closure: { ...closureProfile } } as Prisma.InputJsonObject,
      },
    });
    await tx.auditEvent.create({
      data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.CLOSURE_CREATED, entityType: "Asset", entityId: asset.id, details: { code: asset.code } },
    });
    return asset;
  });
  return NextResponse.json(created, { status: 201 });
}