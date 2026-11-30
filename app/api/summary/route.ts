import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { pdfResponse, readDocumentSettings } from "@/lib/billing/documents";
import { prisma } from "@/lib/prisma";
import { managementSummary } from "@/lib/reports/summary";
import { summaryPdf } from "@/lib/reports/summary-pdf";
import { isAdminRole } from "@/lib/roles";
import { workbook, xlsxResponse } from "@/lib/xlsx/writer";

/**
 * GET /api/summary?month=YYYY-MM[&format=pdf|xlsx] — the management summary (T11):
 * administrators and Accounts. JSON for the page; PDF or Excel to share.
 */
export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role) && session.role !== "ACCOUNTS") return NextResponse.json({ error: "The management summary is for administrators and Accounts." }, { status: 403 });
  const q = new URL(request.url).searchParams;
  const s = await managementSummary(session.organizationId, q.get("month"));
  const format = q.get("format");
  if (format === "xlsx") {
    return xlsxResponse(workbook([{ name: `Summary ${s.month}`, columns: [{ header: "Section", width: 26 }, { header: "Measure", width: 40 }, { header: "Value", width: 18 }, { header: "Note", width: 26 }],
      rows: s.sections.flatMap((sec) => sec.figures.map((f) => [sec.title, f.label, f.value === null ? null : f.unit === "naira" ? { money: f.value } : f.unit === "percent" ? { percent: f.value / 100 } : f.value, f.note ?? null])) }]),
      `summary-${s.month}.xlsx`);
  }
  if (format === "pdf") {
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: session.organizationId }, select: { settings: true } });
    const d = readDocumentSettings(org.settings);
    const pdf = summaryPdf(s, d);
    return pdfResponse({ pdf: pdf.toBuffer(), filename: `summary-${s.month}.pdf` });
  }
  return NextResponse.json(s, { headers: { "Cache-Control": "no-store" } });
}
