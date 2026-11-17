/** KML helpers shared by the asset export and the ROI KMZ export. */

type GeometryObject = { type: string; coordinates?: unknown; geometries?: unknown };

export function xmlValue(value: unknown) {
  const text = value == null ? "" : String(value);
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function isPosition(value: unknown): value is number[] {
  return Array.isArray(value) && value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number";
}

function positionToKml(position: number[]) {
  return `${position[0]},${position[1]}${typeof position[2] === "number" ? `,${position[2]}` : ""}`;
}

function closeRing(ring: number[][]) {
  if (ring.length < 2) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  const same = first.length === last.length && first.every((value, index) => value === last[index]);
  return same ? ring : [...ring, first];
}

function lineCoordinatesToKml(value: unknown) {
  if (!Array.isArray(value)) return null;
  const positions = value.filter(isPosition);
  if (positions.length < 2) return null;
  return positions.map(positionToKml).join(" ");
}

function ringToKml(value: unknown) {
  if (!Array.isArray(value)) return null;
  const positions = value.filter(isPosition);
  if (positions.length < 3) return null;
  return closeRing(positions).map(positionToKml).join(" ");
}

/** GeoJSON geometry → KML geometry element, or null when it cannot be represented. */
export function geometryToKml(geometry: unknown): string | null {
  if (!geometry || typeof geometry !== "object") return null;
  const shape = geometry as GeometryObject;
  if (typeof shape.type !== "string") return null;

  if (shape.type === "Point") {
    if (!isPosition(shape.coordinates)) return null;
    return `<Point><coordinates>${positionToKml(shape.coordinates)}</coordinates></Point>`;
  }
  if (shape.type === "LineString") {
    const line = lineCoordinatesToKml(shape.coordinates);
    if (!line) return null;
    return `<LineString><tessellate>1</tessellate><coordinates>${line}</coordinates></LineString>`;
  }
  if (shape.type === "Polygon") {
    if (!Array.isArray(shape.coordinates) || shape.coordinates.length === 0) return null;
    const [outer, ...inners] = shape.coordinates;
    const outerRing = ringToKml(outer);
    if (!outerRing) return null;
    const innerBoundaries = inners
      .map((ring) => ringToKml(ring))
      .filter((ring): ring is string => Boolean(ring))
      .map((ring) => `<innerBoundaryIs><LinearRing><coordinates>${ring}</coordinates></LinearRing></innerBoundaryIs>`)
      .join("");
    return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${outerRing}</coordinates></LinearRing></outerBoundaryIs>${innerBoundaries}</Polygon>`;
  }
  if (shape.type === "MultiPoint" && Array.isArray(shape.coordinates)) {
    const points = shape.coordinates.filter(isPosition).map((position) => `<Point><coordinates>${positionToKml(position)}</coordinates></Point>`).join("");
    return points ? `<MultiGeometry>${points}</MultiGeometry>` : null;
  }
  if (shape.type === "MultiLineString" && Array.isArray(shape.coordinates)) {
    const lines = shape.coordinates
      .map((line) => lineCoordinatesToKml(line))
      .filter((line): line is string => Boolean(line))
      .map((line) => `<LineString><tessellate>1</tessellate><coordinates>${line}</coordinates></LineString>`)
      .join("");
    return lines ? `<MultiGeometry>${lines}</MultiGeometry>` : null;
  }
  if (shape.type === "MultiPolygon" && Array.isArray(shape.coordinates)) {
    const polygons = shape.coordinates
      .map((polygon) => geometryToKml({ type: "Polygon", coordinates: polygon }))
      .filter((polygon): polygon is string => Boolean(polygon))
      .join("");
    return polygons ? `<MultiGeometry>${polygons}</MultiGeometry>` : null;
  }
  if (shape.type === "GeometryCollection" && Array.isArray(shape.geometries)) {
    const geometries = shape.geometries
      .map((entry) => geometryToKml(entry))
      .filter((entry): entry is string => Boolean(entry))
      .join("");
    return geometries ? `<MultiGeometry>${geometries}</MultiGeometry>` : null;
  }
  return null;
}
