import { IncidentSeverity, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

type HeatmapPoint = {
  longitude: number;
  latitude: number;
  weight: number;
};

export async function GET(request: Request) {
  try {
    const { session, response } = await requireSession();
    if (response || !session) return response;

    const { searchParams } = new URL(request.url);
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const severity = searchParams.get("severity");

    const where: Prisma.IncidentWhereInput = { organizationId: session.organizationId };
    if (session.role === "NOC_ENGINEER") where.currentTeam = "NOC";
    if (session.role === "ENGINEER") where.assignedToId = session.id;

    if (from || to) {
      const createdAt: Record<string, Date> = {};
      if (from) createdAt.gte = new Date(`${from}T00:00:00.000Z`);
      if (to) createdAt.lt = new Date(new Date(`${to}T00:00:00.000Z`).getTime() + 86_400_000);
      if (Object.keys(createdAt).length) where.createdAt = createdAt;
    }

    if (severity && severity !== "ALL") {
      if (!(Object.values(IncidentSeverity) as string[]).includes(severity)) return NextResponse.json({ error: "Unknown severity filter." }, { status: 400 });
      where.severity = severity as IncidentSeverity;
    }

    const incidents = await prisma.incident.findMany({
      where,
      select: {
        severity: true,
        asset: { select: { geometry: true } },
      },
      take: 500,
    });

    const points: HeatmapPoint[] = [];

    for (const incident of incidents) {
      const assetGeom = incident.asset?.geometry as { type?: unknown; coordinates?: unknown } | null | undefined;
      if (!assetGeom || typeof assetGeom !== "object") continue;

      if (assetGeom.type === "Point" && Array.isArray(assetGeom.coordinates)) {
        const coords = assetGeom.coordinates as [number, number];
        if (Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
          points.push({
            longitude: coords[0],
            latitude: coords[1],
            weight: incident.severity === "CRITICAL" ? 3 : incident.severity === "HIGH" ? 2 : 1,
          });
        }
      } else if (assetGeom.type === "LineString" && Array.isArray(assetGeom.coordinates)) {
        const lineCoords = assetGeom.coordinates as [number, number][];
        if (lineCoords.length > 0) {
          const first = lineCoords[0];
          const last = lineCoords[lineCoords.length - 1];
          if (Array.isArray(first) && Number.isFinite(first[0]) && Number.isFinite(first[1])) {
            points.push({ longitude: first[0], latitude: first[1], weight: 1 });
          }
          if (Array.isArray(last) && last !== first && Number.isFinite(last[0]) && Number.isFinite(last[1])) {
            points.push({ longitude: last[0], latitude: last[1], weight: 1 });
          }
        }
      }
    }

    return NextResponse.json({ points });
  } catch (error) {
    console.error("Heatmap API error:", error);
    return NextResponse.json({ points: [], error: "Failed to load heatmap data" }, { status: 200 });
  }
}