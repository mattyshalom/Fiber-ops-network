import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const surveyInclude = {
  asset: { select: { id: true, code: true, name: true, type: true, status: true } },
  createdBy: { select: { id: true, displayName: true, role: true } },
  assignedTo: { select: { id: true, displayName: true, role: true } },
  reviewedBy: { select: { id: true, displayName: true, role: true } },
} satisfies Prisma.AssetSurveyInclude;

const createSchema = z.object({
  assetId: z.uuid(),
  assignedToId: z.uuid(),
  title: z.string().trim().min(3).max(120),
});

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  const [surveys, assignees] = await Promise.all([
    prisma.assetSurvey.findMany({
      where: { organizationId: session.organizationId },
      include: surveyInclude,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    }),
    prisma.user.findMany({
      where: { organizationId: session.organizationId, isActive: true },
      select: { id: true, displayName: true, role: true },
      orderBy: { displayName: "asc" },
    }),
  ]);
  return NextResponse.json({ surveys, assignees });
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role)) return NextResponse.json({ error: "Your role cannot assign asset surveys." }, { status: 403 });
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose an asset, assignee and survey title.", issues: parsed.error.issues }, { status: 400 });

  const result = await prisma.$transaction(async (tx) => {
    const asset = await tx.asset.findFirst({
      where: { id: parsed.data.assetId, organizationId: session.organizationId },
      select: { id: true, code: true, name: true },
    });
    if (!asset) return { kind: "ASSET_NOT_FOUND" as const };
    const assignee = await tx.user.findFirst({
      where: { id: parsed.data.assignedToId, organizationId: session.organizationId, isActive: true },
      select: { id: true, displayName: true, role: true },
    });
    if (!assignee) return { kind: "ASSIGNEE_NOT_FOUND" as const };

    const survey = await tx.assetSurvey.create({
      data: {
        organizationId: session.organizationId,
        assetId: asset.id,
        createdById: session.id,
        assignedToId: assignee.id,
        title: parsed.data.title,
      },
      include: surveyInclude,
    });
    const label = `${asset.code} · ${survey.title}`;
    await tx.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "SURVEY_CREATED",
        entityType: "AssetSurvey",
        entityId: survey.id,
        details: {
          label,
          searchText: `${label} ${asset.name} ${assignee.displayName} ${assignee.role}`,
          changes: {
            status: { from: "—", to: "ASSIGNED" },
            assignee: { from: "—", to: assignee.displayName },
          },
        },
      },
    });
    return { kind: "CREATED" as const, survey };
  });

  if (result.kind === "ASSET_NOT_FOUND") return NextResponse.json({ error: "Asset not found in this organization." }, { status: 404 });
  if (result.kind === "ASSIGNEE_NOT_FOUND") return NextResponse.json({ error: "Assignee not found in this organization." }, { status: 404 });
  return NextResponse.json(result.survey, { status: 201 });
}
