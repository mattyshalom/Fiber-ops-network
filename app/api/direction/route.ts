import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

type DirectionRequest = {
  from: [longitude: number, latitude: number];
  to: [longitude: number, latitude: number];
};

type Step = {
  instruction: string;
  distanceMeters: number;
  durationSeconds: number;
};

type RouteResult = {
  summary: {
    totalDistanceMeters: number;
    totalDurationSeconds: number;
    encodedPolyline: string;
  };
  legs: {
    start: [number, number];
    end: [number, number];
    steps: Step[];
  }[];
};

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;

  const { searchParams } = new URL(request.url);
  const fromLng = searchParams.get("fromLng") ?? "";
  const fromLat = searchParams.get("fromLat") ?? "";
  const toId = searchParams.get("toId") ?? "";

  if (!fromLng || !fromLat || !toId) {
    return NextResponse.json({ error: "Missing required parameters: fromLng, fromLat, toId" }, { status: 400 });
  }

  const from: [number, number] = [parseFloat(fromLng), parseFloat(fromLat)];
  if (!Number.isFinite(from[0]) || !Number.isFinite(from[1])) {
    return NextResponse.json({ error: "Invalid from coordinates" }, { status: 400 });
  }

  // Find the target asset
  const asset = await prisma.asset.findFirst({
    where: { id: toId, organizationId: session.organizationId },
    select: {
      id: true,
      geometry: true,
      code: true,
      name: true,
      type: true,
    },
  });

  if (!asset || !asset.geometry) {
    return NextResponse.json({ error: "Asset not found or has no geometry" }, { status: 404 });
  }

  const geometry = asset.geometry as { type?: unknown; coordinates?: unknown };
  const coords = geometry.type === "Point" && Array.isArray(geometry.coordinates) ? geometry.coordinates : null;
  if (!coords || typeof coords[0] !== "number" || typeof coords[1] !== "number") {
    return NextResponse.json({ error: "Asset geometry is not a Point" }, { status: 400 });
  }
  const to: [number, number] = [coords[0], coords[1]];

  // Use OSRM or similar routing service - for now return simplified walking route
  // In production, this would integrate with a routing API like OSRM, Mapbox, or GraphHopper
  const distanceMeters = haversineDistance(from, to);

  // Generate simple step instructions
  const steps: Step[] = [];
  const baseDuration = Math.round(distanceMeters / 1.4); // ~1.4 m/s walking speed

  if (distanceMeters < 100) {
    steps.push({
      instruction: `Walk directly to ${asset.code} · ${asset.name}`,
      distanceMeters: Math.round(distanceMeters),
      durationSeconds: baseDuration,
    });
  } else {
    // Simplified step breakdown
    const intermediateLng = (from[0] + to[0]) / 2;
    const intermediateLat = (from[1] + to[1]) / 2;
    const intermediateDist = haversineDistance(from, [intermediateLng, intermediateLat]);

    steps.push({
      instruction: `Head towards ${asset.code} · ${asset.name} for ${Math.round(intermediateDist)}m`,
      distanceMeters: Math.round(intermediateDist),
      durationSeconds: Math.round(baseDuration * 0.5),
    });
    steps.push({
      instruction: `Continue to ${asset.code} · ${asset.name}`,
      distanceMeters: Math.round(distanceMeters - intermediateDist),
      durationSeconds: Math.round(baseDuration * 0.5),
    });
  }

  function haversineDistance(a: [number, number], b: [number, number]): number {
    const R = 6371000; // Earth radius in meters
    const toRad = Math.PI / 180;
    const dLat = (b[1] - a[1]) * toRad;
    const dLon = (b[0] - a[0]) * toRad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  return NextResponse.json({
    summary: {
      totalDistanceMeters: Math.round(distanceMeters),
      totalDurationSeconds: baseDuration,
      encodedPolyline: "", // Would be provided by routing service
    },
    legs: [{
      start: from,
      end: to,
      steps,
    }],
    asset: {
      id: asset.id,
      code: asset.code,
      name: asset.name,
      type: asset.type,
    },
  });
}