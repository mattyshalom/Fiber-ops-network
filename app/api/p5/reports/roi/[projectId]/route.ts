import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { canEditTopology, requireSession } from "@/lib/api";
import { flags } from "@/lib/feature-flags";
import { withOrgScope } from "@/lib/org-partitioning";
import { roiAssumptionsSchema, roiToCsv } from "@/lib/p5/roi";
import { buildRoiKml, loadProjectRoi } from "@/lib/p5/roi-data";
import { prisma } from "@/lib/prisma";
import { createZip } from "@/lib/zip";

/**
 * GET /api/p5/reports/roi/:projectId?format=json|csv|kmz
 *   ROI forecast for one project (lib/p5/roi.ts). JSON is the default.
 * PUT /api/p5/reports/roi/:projectId  { ...assumptions }
 *   Save the project's ROI assumptions; returns the recalculated report.
 *
 * Auth: topology editors (planners, NOC, field supervisors, admins).
 * Feature gate: P5_ROI_REPORTS_ENABLED (404 when off).
 */
type Context = { params: Promise<{ projectId: string }> };
const UUID = /^[0-9a-f-]{36}$/i;

async function guard(projectId: string) {
  const { session, response } = await requireSession();
  if (response || !session) return { response };
  if (!flags.p5RoiReports) return { response: NextResponse.json({ error: "ROI reports are not enabled." }, { status: 404 }) };
  if (!canEditTopology(session.role)) return { response: NextResponse.json({ error: "Your role cannot view ROI reports." }, { status: 403 }) };
  if (!UUID.test(projectId)) return { response: NextResponse.json({ error: "Project not found." }, { status: 404 }) };
  return { session };
}

const safeName = (code: string) => code.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) || "project";

export async function GET(request: Request, { params }: Context) {
  const { projectId } = await params;
  const { session, response } = await guard(projectId);
  if (!session) return response;
  const format = new URL(request.url).searchParams.get("format") ?? "json";
  if (!["json", "csv", "kmz"].includes(format)) return NextResponse.json({ error: "format must be json, csv or kmz." }, { status: 400 });

  const roi = await loadProjectRoi(session.organizationId, projectId);
  if (!roi) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  const file = `roi-${safeName(roi.project.code)}`;

  if (format === "csv") {
    return new NextResponse(roiToCsv(roi.project, roi.report), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file}.csv"` },
    });
  }
  if (format === "kmz") {
    const kmz = createZip([{ name: "doc.kml", data: buildRoiKml(roi) }]);
    return new NextResponse(new Uint8Array(kmz), {
      headers: { "Content-Type": "application/vnd.google-earth.kmz", "Content-Disposition": `attachment; filename="${file}.kmz"` },
    });
  }
  return NextResponse.json({ project: roi.project, boq: roi.boq, savedAssumptions: roi.savedAssumptions ?? null, ...roi.report });
}

export async function PUT(request: Request, { params }: Context) {
  const { projectId } = await params;
  const { session, response } = await guard(projectId);
  if (!session) return response;
  const parsed = roiAssumptionsSchema.strict().safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") }, { status: 400 });
  }
  const project = await prisma.project.findFirst({ where: withOrgScope(session, { id: projectId }), select: { id: true, code: true } });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  await prisma.$transaction([
    prisma.project.update({ where: { id: project.id }, data: { roiAssumptions: parsed.data as Prisma.InputJsonObject } }),
    prisma.auditEvent.create({
      data: {
        organizationId: session.organizationId,
        actorId: session.id,
        action: "PROJECT_ROI_ASSUMPTIONS_UPDATED",
        entityType: "Project",
        entityId: project.id,
        details: { label: `${project.code} · ROI assumptions`, ...parsed.data } as Prisma.InputJsonObject,
      },
    }),
  ]);
  const roi = await loadProjectRoi(session.organizationId, projectId);
  return NextResponse.json({ project: roi!.project, boq: roi!.boq, savedAssumptions: parsed.data, ...roi!.report });
}
