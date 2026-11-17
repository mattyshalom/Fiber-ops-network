import { NextResponse } from "next/server";
import { canEditTopology, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { capacityUtilization } from "@/lib/pop";

function csvValue(value: unknown) {
  const text = value == null ? "" : typeof value === "string" ? value : JSON.stringify(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role)) {
    return NextResponse.json({ error: "You do not have permission to export POP reports." }, { status: 403 });
  }

  const pops = await prisma.asset.findMany({
    where: { organizationId: session.organizationId, type: "POP" },
    include: { project: { select: { code: true, name: true } } },
    orderBy: { code: "asc" },
  });

  const columns = [
    "id", "code", "name", "status", "siteType", "regionId", "projectCode",
    "racksUsed", "racksTotal", "racksUtilizationPct",
    "odfPortsUsed", "odfPortsTotal", "odfPortsUtilizationPct",
    "fiberPortsUsed", "fiberPortsTotal", "fiberPortsUtilizationPct",
    "needsReview", "version",
  ];

  type PopProperties = { pop?: { siteType?: string; regionId?: string; needsReview?: boolean; capacity?: Record<string, unknown> } };
  const rows = pops.map((asset) => {
    const props = (asset.properties && typeof asset.properties === "object" ? asset.properties : {}) as PopProperties;
    const pop = props.pop ?? {};
    const cap = pop.capacity ?? {};
    const racksUsed = Number(cap.racksUsed ?? 0) || 0;
    const racksTotal = Number(cap.racksTotal ?? 0) || 0;
    const odfUsed = Number(cap.odfPortsUsed ?? 0) || 0;
    const odfTotal = Number(cap.odfPortsTotal ?? 0) || 0;
    const fiberUsed = Number(cap.fiberPortsUsed ?? 0) || 0;
    const fiberTotal = Number(cap.fiberPortsTotal ?? 0) || 0;
    return [
      asset.id,
      asset.code,
      asset.name,
      asset.status,
      pop.siteType ?? "",
      pop.regionId ?? "",
      asset.project?.code ?? "",
      racksUsed,
      racksTotal,
      capacityUtilization(racksUsed, racksTotal) ?? "",
      odfUsed,
      odfTotal,
      capacityUtilization(odfUsed, odfTotal) ?? "",
      fiberUsed,
      fiberTotal,
      capacityUtilization(fiberUsed, fiberTotal) ?? "",
      pop.needsReview ? "true" : "false",
      asset.version,
    ].map(csvValue).join(",");
  });

  return new NextResponse([columns.join(","), ...rows].join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="thinknet-pops.csv"',
    },
  });
}