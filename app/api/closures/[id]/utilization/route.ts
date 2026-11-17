import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { utilizationPct, utilizationLevel, normalizeClosureProfile } from "@/lib/closure";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const closure = await prisma.asset.findFirst({ where: { id, organizationId: session.organizationId, type: "CLOSURE" } });
  if (!closure) return NextResponse.json({ error: "Closure not found." }, { status: 404 });
  const connections = await prisma.fiberConnection.findMany({
    where: { assetId: closure.id, organizationId: session.organizationId, status: { not: "RETIRED" } },
    select: { id: true, endpointAId: true, endpointBId: true, status: true },
  });
  const splicesUsed = connections.length;
  const endpointIds = Array.from(new Set(connections.flatMap((c) => [c.endpointAId, c.endpointBId]).filter(Boolean)));
  let strandsThrough = 0;
  if (endpointIds.length) {
    const endpoints = await prisma.fiberEndpoint.findMany({ where: { id: { in: endpointIds } }, select: { strandId: true } });
    strandsThrough = new Set(endpoints.map((e) => e.strandId).filter(Boolean)).size;
  }
  const profile = normalizeClosureProfile((closure.properties as { closure?: unknown } | null)?.closure);
  const cap = profile.spliceCapacity ?? 0;
  const pct = utilizationPct(splicesUsed, cap);
  return NextResponse.json({
    closureId: closure.id,
    spliceCapacity: cap,
    splicesUsed,
    strandsThrough,
    utilizationPct: pct,
    utilizationLevel: utilizationLevel(pct),
    linkedSplices: connections,
  });
}