import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { flags } from "@/lib/feature-flags";
import { withOrgScope } from "@/lib/org-partitioning";
import { prisma } from "@/lib/prisma";

/**
 * GET /api/p5/otdr/faults — unresolved OTDR faults that could be placed on the
 * map, for the map overlay. Newest first, capped at 500.
 */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!flags.p5OtdrParser) return NextResponse.json({ error: "OTDR trace analysis is not enabled." }, { status: 404 });
  const faults = await prisma.otdrFault.findMany({
    where: withOrgScope(session, { status: { not: "RESOLVED" } }),
    orderBy: { recordedAt: "desc" },
    take: 500,
    select: {
      id: true, traceId: true, reason: true, detail: true, distanceKm: true, lossDb: true, location: true, geometry: true,
      affectedCustomers: true, atRiskCustomers: true, status: true, recordedAt: true,
      trace: { select: { fileName: true } },
    },
  });
  return NextResponse.json(faults.filter((f) => {
    const g = f.geometry as { type?: string; coordinates?: unknown } | null;
    return g?.type === "Point" && Array.isArray(g.coordinates);
  }));
}
