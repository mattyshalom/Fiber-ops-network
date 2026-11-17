import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { requireKpi } from "@/lib/kpi/access";
import { KPI_ROLE_LABEL, RATING_LABEL, isKpiRole } from "@/lib/kpi/catalog";
import { csvCell } from "@/lib/csv";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";

/**
 * GET /api/kpi/export?year=YYYY — signed appraisals for HR as CSV (administrators).
 * One row per person per signed month; drafts are never exported. Each export is audited.
 */
export async function GET(request: Request) {
  const { viewer, response } = await requireKpi();
  if (!viewer) return response;
  if (!isAdminRole(viewer.role)) return NextResponse.json({ error: "Only an administrator can export appraisals." }, { status: 403 });
  const raw = new URL(request.url).searchParams.get("year");
  const year = Number(raw);
  if (!raw || !Number.isInteger(year) || year < 2020 || year > 2100) return NextResponse.json({ error: "Year must be like 2026." }, { status: 400 });
  const rows = await prisma.kpiAppraisal.findMany({
    where: { organizationId: viewer.organizationId, status: "SIGNED", period: { startsWith: `${year}-` } },
    include: { user: { select: { displayName: true, email: true } }, appraiser: { select: { displayName: true } } },
    orderBy: [{ period: "asc" }, { user: { displayName: "asc" } }],
  });
  const header = ["Month", "Name", "Email", "Role", "Overall score (advisory)", "Rating", "Rating meaning", "Appraiser", "Signed", "Acknowledged", "Appraiser comment", "Staff response"];
  const date = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");
  const lines = rows.map((r) => [
    r.period, r.user.displayName, r.user.email, isKpiRole(r.role) ? KPI_ROLE_LABEL[r.role] : r.role,
    r.overallScore, r.rating, r.rating ? RATING_LABEL[r.rating] : "", r.appraiser?.displayName ?? "",
    date(r.signedAt), date(r.staffAcknowledgedAt), r.comment ?? "", r.staffComment ?? "",
  ].map(csvCell).join(","));
  await prisma.auditEvent.create({ data: { organizationId: viewer.organizationId, actorId: viewer.id, action: AUDIT.KPI_APPRAISALS_EXPORTED, entityType: "KpiAppraisal", entityId: String(year), details: { label: `Appraisals for ${year} exported`, rows: rows.length } } });
  // UTF-8 byte-order mark so spreadsheet programs read names with accents correctly.
  return new NextResponse(`﻿${[header.join(","), ...lines].join("\r\n")}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="fiberops-appraisals-${year}.csv"`, "Cache-Control": "no-store" },
  });
}
