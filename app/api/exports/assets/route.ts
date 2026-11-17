import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { geometryToKml, xmlValue } from "@/lib/kml";
import { prisma } from "@/lib/prisma";

function csvValue(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const format = new URL(request.url).searchParams.get("format") ?? "geojson";
  const assets = await prisma.asset.findMany({
    where: { organizationId: session.organizationId },
    include: { project: { select: { code: true } } },
    orderBy: { code: "asc" },
  });
  if (format === "csv") {
    const columns = ["id", "code", "name", "type", "status", "ownership", "project", "geometry", "strandCount"];
    const rows = assets.map((asset) => [
      asset.id, asset.code, asset.name, asset.type, asset.status, asset.ownership, asset.project?.code ?? "", asset.geometry, asset.strandCount,
    ].map(csvValue).join(","));
    return new NextResponse([columns.join(","), ...rows].join("\r\n"), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="thinknet-assets.csv"' },
    });
  }
  if (format === "kml") {
    const placemarks = assets
      .map((asset) => {
        const geometry = geometryToKml(asset.geometry);
        if (!geometry) return null;
        const attributes: [string, unknown][] = [
          ["id", asset.id],
          ["code", asset.code],
          ["name", asset.name],
          ["type", asset.type],
          ["status", asset.status],
          ["ownership", asset.ownership],
          ["project", asset.project?.code ?? ""],
          ["strandCount", asset.strandCount],
          ["version", asset.version],
        ];
        const data = attributes
          .map(([name, value]) => `<Data name="${xmlValue(name)}"><value>${xmlValue(value)}</value></Data>`)
          .join("");
        const title = asset.name?.trim() || asset.code;
        return `<Placemark><name>${xmlValue(title)}</name><ExtendedData>${data}</ExtendedData>${geometry}</Placemark>`;
      })
      .filter((placemark): placemark is string => Boolean(placemark))
      .join("");
    const document = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>ThinkNet FiberOps assets</name>
    ${placemarks}
  </Document>
</kml>`;
    return new NextResponse(document, {
      headers: {
        "Content-Type": "application/vnd.google-earth.kml+xml; charset=utf-8",
        "Content-Disposition": 'attachment; filename="thinknet-assets.kml"',
      },
    });
  }
  if (format !== "geojson") return NextResponse.json({ error: "Supported formats are geojson, csv, and kml." }, { status: 400 });
  return NextResponse.json({
    type: "FeatureCollection",
    features: assets.map((asset) => ({
      type: "Feature",
      id: asset.id,
      geometry: asset.geometry,
      properties: {
        code: asset.code, name: asset.name, type: asset.type, status: asset.status,
        ownership: asset.ownership, project: asset.project?.code ?? null, strandCount: asset.strandCount,
        version: asset.version,
      },
    })),
  }, {
    headers: { "Content-Disposition": 'attachment; filename="thinknet-assets.geojson"' },
  });
}
