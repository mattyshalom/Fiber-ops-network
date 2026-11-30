import type { DocumentSettings } from "@/lib/billing/documents";
import { PdfDocument } from "@/lib/pdf/writer";
import { formatFigure, type Summary } from "@/lib/reports/summary";

/** The management summary as a one- or two-page PDF (T11). */
export function summaryPdf(s: Summary, d: DocumentSettings) {
  const pdf = new PdfDocument({ title: `Management summary ${s.month}`, author: d.legalName || s.organization });
  const M = 48; const right = pdf.width - M;
  pdf.text(d.legalName || s.organization, M, 60, { size: 16, bold: true });
  pdf.text("MANAGEMENT SUMMARY", right, 60, { size: 14, bold: true, align: "right" });
  pdf.text(new Date(`${s.month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" }), right, 78, { size: 11, align: "right" });
  pdf.text(`Prepared ${s.generatedAt.toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`, right, 92, { size: 8, color: [0.42, 0.45, 0.5], align: "right" });
  let y = 120;
  for (const sec of s.sections) {
    if (y + 24 + sec.figures.length * 16 > pdf.height - 60) { pdf.addPage(); y = 60; }
    pdf.rect(M, y, pdf.width - 2 * M, 20, [0.95, 0.96, 0.97]);
    pdf.text(sec.title.toUpperCase(), M + 8, y + 13, { size: 8, bold: true, color: [0.42, 0.45, 0.5] });
    y += 32;
    for (const f of sec.figures) {
      pdf.text(f.label, M + 8, y, { size: 10 });
      if (f.note) pdf.text(f.note, right - 150, y, { size: 8, color: [0.42, 0.45, 0.5], align: "right" });
      pdf.text(formatFigure(f), right - 8, y, { size: 10, bold: true, align: "right" });
      y += 16;
    }
    y += 10;
  }
  pdf.paragraph("Counted from FiberOps records for the month (Africa/Lagos time). \"Now\" figures are as at the time of printing.", M, pdf.height - 50, pdf.width - 2 * M, { size: 8, color: [0.42, 0.45, 0.5] });
  return pdf;
}
