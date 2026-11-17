/**
 * Staged import parsing and validation for CSV, GeoJSON, and KML asset uploads.
 *
 * Every row is validated and reported individually. Nothing is written here;
 * the API route applies validated rows transactionally (all-or-nothing, with
 * per-row reports on failure) after a dry run preview.
 *
 * Column mapping: callers may pass `columns` (canonical field -> source
 * header/property name) so files with their own naming can be staged without
 * renaming. Unmapped fields fall back to the documented aliases.
 */

export type ImportFormat = "CSV" | "GEOJSON" | "KML";

export type ImportRowIssue = { row: number; message: string };

/** Canonical asset fields a file column (or GeoJSON/KML property) can feed. */
export const CANONICAL_IMPORT_COLUMNS = [
  "code",
  "name",
  "type",
  "status",
  "ownership",
  "strandCount",
  "tubeCount",
  "color",
  "latitude",
  "longitude",
  "route",
  "projectCode",
] as const;

export type CanonicalImportColumn = (typeof CANONICAL_IMPORT_COLUMNS)[number];

/** Columns a file must map before any row can be applied. */
export const REQUIRED_IMPORT_COLUMNS = ["code", "name", "type"] as const;

/** Labels for the mapping UI, so the field names live in one place. */
export const IMPORT_COLUMN_LABELS: Record<CanonicalImportColumn, string> = {
  code: "Asset identifier",
  name: "Asset name",
  type: "Asset type",
  status: "Deployment status",
  ownership: "Ownership",
  strandCount: "Strand count",
  tubeCount: "Tube count",
  color: "Cable colour",
  latitude: "Latitude",
  longitude: "Longitude",
  route: "Cable route",
  projectCode: "Project code",
};

/**
 * Maps a canonical field to the source header/property name in the uploaded file.
 * A `null` value means "deliberately unmapped": the alias fallback is skipped, so
 * a column the user rejected (say a legacy `id` that is not the asset code) is
 * not picked back up.
 */
export type ImportColumnMap = Partial<Record<CanonicalImportColumn, string | null>>;

/**
 * Fallback aliases (compared case-insensitively) used when the caller does not
 * map a canonical field explicitly. Covers the legacy backup's naming as well
 * as common CSV header styles.
 */
const COLUMN_ALIASES: Record<CanonicalImportColumn, string[]> = {
  code: ["code", "identifier", "id", "assetid", "asset_id", "assetcode", "asset_code"],
  name: ["name", "assetname", "asset_name", "label", "title"],
  type: ["type", "assettype", "asset_type", "kind", "category"],
  status: ["status", "deploymentstatus", "deployment_status", "state"],
  ownership: ["ownership", "owner"],
  strandCount: ["strandcount", "strands", "strand_count", "fibercount", "fiber_count", "cores"],
  tubeCount: ["tubecount", "tubes", "tube_count"],
  color: ["color", "colour", "cablecolor", "cable_color"],
  latitude: ["latitude", "lat", "y"],
  longitude: ["longitude", "lon", "lng", "long", "x"],
  route: ["route", "routewkt", "coordinates", "path", "wkt", "geometry"],
  projectCode: ["projectcode", "project", "project_code", "projectname", "project_name"],
};

export type ImportPreview = {
  format: ImportFormat;
  rowCount: number;
  valid: ParsedImportAsset[];
  issues: ImportRowIssue[];
  duplicates: { row: number; code: string }[];
  /** Distinct source headers/property names seen in the file, for mapping UI. */
  sourceKeys: string[];
  /** Canonical field -> source key the preview resolved automatically. */
  detectedColumns: ImportColumnMap;
  /** Coordinate reference the preview assumed; the user must confirm it before apply. */
  crs: { assumed: "EPSG:4326"; note: string };
};

export type ParsedImportAsset = {
  row: number;
  code: string;
  name: string;
  type: string;
  status: string;
  ownership: string;
  strandCount: number | null;
  tubeCount: number | null;
  color: string | null;
  /** Point location for point assets; first route vertex for cables. */
  latitude: number | null;
  longitude: number | null;
  /** Full route for cables: [longitude, latitude] pairs. */
  route: [number, number][] | null;
  projectCode: string | null;
};

const CRS_NOTE =
  "Coordinates are read as WGS84 longitude/latitude (EPSG:4326). Confirm the source file uses this reference before applying.";

export const IMPORT_ASSET_TYPES = [
  "POP",
  "CABLE",
  "FDT",
  "FAT",
  "CLOSURE",
  "TERMINAL",
  "POLE",
  "HANDHOLE",
  "MANHOLE",
] as const;

const IMPORT_STATUSES = ["PLANNED", "INSTALLED", "COMMISSIONED", "DAMAGED", "RETIRED"] as const;
const IMPORT_OWNERSHIP = ["OWNED", "LEASED", "PARTNER", "UNKNOWN"] as const;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const MAX_ROWS = 5000;

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}

/**
 * Resolves the source key for every canonical column.
 *
 * Explicit `columns` entries win; an explicit `null` leaves the column unmapped
 * and stops the alias fallback. Otherwise the aliases above are matched
 * case-insensitively against the file's own keys, so a file with headers such
 * as "Asset ID" or "Cores" stages without renaming.
 */
export function resolveColumnMap(sourceKeys: string[], columns?: ImportColumnMap): ImportColumnMap {
  const byLower = new Map(sourceKeys.map((key) => [key.toLowerCase().replace(/[\s_-]/g, ""), key]));
  const resolved: ImportColumnMap = {};
  for (const canonical of CANONICAL_IMPORT_COLUMNS) {
    const explicit = columns?.[canonical];
    if (explicit === null) continue;
    if (explicit && sourceKeys.includes(explicit)) {
      resolved[canonical] = explicit;
      continue;
    }
    const match = COLUMN_ALIASES[canonical]
      .map((alias) => byLower.get(alias.replace(/[\s_-]/g, "")))
      .find((key): key is string => Boolean(key));
    if (match) resolved[canonical] = match;
  }
  return resolved;
}

/**
 * Rewrites a raw row so `validateRow` reads canonical keys. Values already on
 * the canonical names (GeoJSON properties, mapped files) are preserved.
 */
function normalizeRecord(record: Record<string, unknown>, map: ImportColumnMap): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...record };
  for (const canonical of CANONICAL_IMPORT_COLUMNS) {
    const source = map[canonical];
    if (!source) continue;
    const canonicalValue = clean(normalized[canonical]);
    if (canonicalValue) continue;
    const sourceValue = record[source];
    if (sourceValue !== undefined && sourceValue !== null && clean(sourceValue)) {
      normalized[canonical] = sourceValue;
    }
  }
  return normalized;
}

/**
 * Parses WKT-style LINESTRING coordinates, which KML/CSV exports commonly use
 * ("LINESTRING (3.58 6.67, 3.59 6.69)").
 */
function parseWktRoute(raw: string): [number, number][] | null {
  const match = /LINESTRING\s*\(([^)]*)\)/i.exec(raw);
  if (!match) return null;
  const vertices = match[1].split(",").map((pair) => pair.trim().split(/\s+/));
  const route: [number, number][] = [];
  for (const [lonText, latText] of vertices) {
    const longitude = Number(lonText);
    const latitude = Number(latText);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
    route.push([longitude, latitude]);
  }
  return route.length >= 2 ? route : null;
}

function parseOptionalInt(raw: string, field: string, row: number, issues: ImportRowIssue[]): number | null {
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    issues.push({ row, message: `${field} must be a positive whole number.` });
    return null;
  }
  return value;
}

function validateRow(record: Record<string, unknown>, row: number, issues: ImportRowIssue[]): ParsedImportAsset | null {
  const upper = (value: string) => value.toUpperCase();
  const code = clean(record.code ?? record.Code ?? record.CODE ?? record.identifier);
  const name = clean(record.name ?? record.Name ?? record.NAME);
  const rawType = upper(clean(record.type ?? record.Type ?? record.assetType ?? record.asset_type));
  const rawStatus = upper(clean(record.status ?? record.Status ?? record.deploymentStatus ?? "PLANNED")) || "PLANNED";
  const rawOwnership = upper(clean(record.ownership ?? record.Ownership ?? "UNKNOWN")) || "UNKNOWN";
  const rawStrands = clean(record.strandCount ?? record.strands ?? record.strand_count);
  const rawTubes = clean(record.tubeCount ?? record.tubes ?? record.tube_count);
  const rawColor = clean(record.color ?? record.Color ?? record.cableColor);
  const latitudeRaw = clean(record.latitude ?? record.lat ?? record.Latitude ?? record.y);
  const longitudeRaw = clean(record.longitude ?? record.lon ?? record.lng ?? record.Longitude ?? record.x);
  // Cables can carry a full route as "lonA,latA;lonB,latB;…" in route/routeWkt/coordinates.
  const rawRoute = clean(record.route ?? record.routeWkt ?? record.coordinates ?? record.path);
  const projectCode = clean(record.projectCode ?? record.project ?? record.Project) || null;

  let failed = false;
  const fail = (message: string) => {
    issues.push({ row, message });
    failed = true;
  };

  if (!code) fail("Missing asset identifier (code).");
  else if (code.length > 80) fail("Asset identifier must be 80 characters or fewer.");
  if (!name) fail("Missing asset name.");
  else if (name.length > 160) fail("Asset name must be 160 characters or fewer.");
  if (!IMPORT_ASSET_TYPES.includes(rawType as (typeof IMPORT_ASSET_TYPES)[number])) {
    // Fail fast: coordinate requirements depend on the asset type, so further
    // checks would only add misleading follow-on errors for one bad value.
    fail(`Unknown asset type "${rawType || "—"}". Use one of: ${IMPORT_ASSET_TYPES.join(", ")}.`);
    return null;
  }
  if (!IMPORT_STATUSES.includes(rawStatus as (typeof IMPORT_STATUSES)[number])) {
    fail(`Unknown status "${rawStatus}". Use one of: ${IMPORT_STATUSES.join(", ")}.`);
  }
  if (!IMPORT_OWNERSHIP.includes(rawOwnership as (typeof IMPORT_OWNERSHIP)[number])) {
    fail(`Unknown ownership "${rawOwnership}". Use one of: ${IMPORT_OWNERSHIP.join(", ")}.`);
  }
  // An out-of-range strand count is treated as unusable (null) so the cable
  // also reports the missing-strand requirement instead of silently keeping
  // a value the backend would reject.
  let strandCount = parseOptionalInt(rawStrands, "Strand count", row, issues);
  const tubeCount = parseOptionalInt(rawTubes, "Tube count", row, issues);
  if (strandCount !== null && strandCount > 1728) {
    issues.push({ row, message: "Strand count cannot exceed 1728." });
    strandCount = null;
  }
  if (rawType !== "CABLE" && rawStrands) fail("Only cable rows can carry a strand count.");
  if (rawType !== "CABLE" && rawTubes) fail("Only cable rows can carry a tube count.");
  if (rawType === "CABLE" && strandCount === null) {
    // Report the blocking problem first; route errors on a cable without a
    // usable strand count would only be follow-on noise.
    fail("Cable rows require a strand count.");
    return null;
  }
  if (tubeCount !== null && strandCount !== null && tubeCount > strandCount) fail("A cable cannot have more tubes than strands.");
  if (rawColor && !HEX_COLOR.test(rawColor)) fail('Cable colour must be a #rrggbb hex value (or blank).');
  if (failed) return null;

  const route = parseRoute(rawRoute, row, issues);

  let latitude: number | null = null;
  let longitude: number | null = null;
  if (latitudeRaw || longitudeRaw) {
    latitude = Number(latitudeRaw);
    longitude = Number(longitudeRaw);
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90) fail("Latitude must be between -90 and 90.");
    if (!Number.isFinite(longitude) || Math.abs(longitude) > 180) fail("Longitude must be between -180 and 180.");
  }
  if (rawType === "CABLE") {
    if (!route) fail('Cable rows need a route: set a "route" column with two or more "longitude,latitude" vertices separated by semicolons (e.g. "3.61,6.71;3.615,6.715").');
  } else if (latitude === null || longitude === null) {
    fail("Point assets require latitude and longitude. Rows without coordinates are reported, not placed approximately.");
  }

  if (failed) return null;
  return {
    row,
    code,
    name,
    type: rawType,
    status: rawStatus,
    ownership: rawOwnership,
    strandCount: strandCount ?? null,
    tubeCount: tubeCount ?? null,
    color: rawColor ? rawColor.toLowerCase() : null,
    latitude: route ? route[0][1] : latitude,
    longitude: route ? route[0][0] : longitude,
    route: rawType === "CABLE" ? route : null,
    projectCode,
  };
}

/**
 * Parses "lon,lat;lon,lat;…" cable routes. Returns null (recording an issue)
 * when the text is present but unusable; returns null silently when blank so
 * the caller can require it for cables only.
 */
function parseRoute(raw: string, row: number, issues: ImportRowIssue[]): [number, number][] | null {
  if (!raw) return null;
  if (/LINESTRING/i.test(raw)) {
    // GIS exports commonly carry the route as WKT rather than a list of pairs.
    const wkt = parseWktRoute(raw);
    if (wkt) return wkt;
    issues.push({ row, message: 'Cable route WKT could not be read. Use LINESTRING (longitude latitude, longitude latitude).' });
    return null;
  }
  const vertices = raw.split(";").map((part) => part.trim()).filter(Boolean);
  if (vertices.length < 2) {
    issues.push({ row, message: 'Cable route needs at least two "longitude,latitude" vertices separated by semicolons.' });
    return null;
  }
  const route: [number, number][] = [];
  for (const vertex of vertices) {
    const [lonText, latText] = vertex.split(",").map((part) => part.trim());
    const longitude = Number(lonText);
    const latitude = Number(latText);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      issues.push({ row, message: `Cable route vertex "${vertex}" is not a valid longitude,latitude pair.` });
      return null;
    }
    route.push([longitude, latitude]);
  }
  return route;
}

/** Minimal CSV parser: handles quoted fields, escaped quotes, and CRLF. */
export function parseCsv(text: string): { headers: string[]; records: Record<string, string>[]; error?: string } {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (inQuotes) return { headers: [], records: [], error: "Unterminated quoted field in CSV." };
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const nonEmpty = rows.filter((entry) => entry.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length === 0) return { headers: [], records: [], error: "No data rows found in CSV." };
  const headers = nonEmpty[0].map((header) => header.trim());
  const records = nonEmpty.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      record[header] = (cells[index] ?? "").trim();
    });
    return record;
  });
  return { headers, records };
}

function featureCoordinates(feature: {
  geometry?: { type?: string; coordinates?: unknown } | null;
}): { latitude: number | null; longitude: number | null; route: [number, number][] | null } {
  const geometry = feature.geometry;
  if (!geometry || !Array.isArray(geometry.coordinates)) return { latitude: null, longitude: null, route: null };
  if (geometry.type === "Point") {
    const [longitude, latitude] = geometry.coordinates as unknown[];
    return {
      latitude: typeof latitude === "number" ? latitude : null,
      longitude: typeof longitude === "number" ? longitude : null,
      route: null,
    };
  }
  if (geometry.type === "LineString") {
    const pairs = (geometry.coordinates as unknown[]).filter(
      (pair): pair is [number, number] => Array.isArray(pair) && typeof pair[0] === "number" && typeof pair[1] === "number",
    );
    if (pairs.length < 2) return { latitude: null, longitude: null, route: null };
    return { latitude: pairs[0][1], longitude: pairs[0][0], route: pairs.map(([longitude, latitude]) => [longitude, latitude]) };
  }
  return { latitude: null, longitude: null, route: null };
}

type KmlPlacemark = { name: string | null; properties: Record<string, string>; coordinates: string | null; isLine: boolean; lineString: string | null };

/** Strips CDATA wrappers and unescapes the XML entities used in KML text. */
function xmlText(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&")
    .trim();
}

/**
 * Minimal KML reader. Extracts Placemarks with their name, ExtendedData
 * (SimpleData/Data elements), and point or LineString coordinates.
 *
 * This is intentionally a narrow, tested parser for the two geometries the
 * importer places; it does not claim full KML/KMZ coverage (no NetworkLinks,
 * overlays, styles, or time spans). KMZ archives are not read — export as KML.
 */
export function parseKml(text: string): { placemarks: KmlPlacemark[]; error?: string } {
  if (/<NetworkLink\b/i.test(text)) {
    return { placemarks: [], error: "This KML relies on NetworkLinks, which the importer does not follow. Export a flattened KML and try again." };
  }
  const placemarkBlocks = [...text.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi)].map((match) => match[1]);
  if (placemarkBlocks.length === 0) return { placemarks: [], error: "No Placemarks found in this KML file." };
  const placemarks: KmlPlacemark[] = [];
  for (const block of placemarkBlocks) {
    const nameMatch = /<name>([\s\S]*?)<\/name>/i.exec(block);
    const properties: Record<string, string> = {};
    for (const data of block.matchAll(/<Data\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/Data>/gi)) {
      const value = /<value>([\s\S]*?)<\/value>/i.exec(data[2]);
      properties[xmlText(data[1])] = value ? xmlText(value[1]) : "";
    }
    for (const simple of block.matchAll(/<SimpleData\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/SimpleData>/gi)) {
      properties[xmlText(simple[1])] = xmlText(simple[2]);
    }
    for (const simple of block.matchAll(/<SimpleField\b[^>]*name="([^"]+)"/gi)) {
      if (!(simple[1] in properties)) properties[xmlText(simple[1])] = "";
    }
    const lineMatch = /<LineString\b[^>]*>([\s\S]*?)<\/LineString>/i.exec(block);
    const lineString = lineMatch ? (/<coordinates>([\s\S]*?)<\/coordinates>/i.exec(lineMatch[1])?.[1] ?? null) : null;
    const pointMatch = /<Point\b[^>]*>([\s\S]*?)<\/Point>/i.exec(block);
    const coordinates = lineString
      ? null
      : pointMatch ? (/<coordinates>([\s\S]*?)<\/coordinates>/i.exec(pointMatch[1])?.[1] ?? null) : null;
    placemarks.push({
      name: nameMatch ? xmlText(nameMatch[1]) : null,
      properties,
      coordinates,
      isLine: Boolean(lineString),
      lineString,
    });
  }
  return { placemarks };
}

/** Converts a KML coordinate blob ("lon,lat[,alt] lon,lat,…") to WGS84 pairs. */
function parseKmlCoordinates(raw: string): [number, number][] {
  const route: [number, number][] = [];
  for (const tuple of raw.trim().split(/\s+/)) {
    const [lonText, latText] = tuple.split(",");
    const longitude = Number(lonText);
    const latitude = Number(latText);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return [];
    route.push([longitude, latitude]);
  }
  return route;
}

function emptyPreview(format: ImportFormat, message: string, sourceKeys: string[] = [], detectedColumns: ImportColumnMap = {}): ImportPreview {
  return {
    format,
    rowCount: 0,
    valid: [],
    issues: [{ row: 0, message }],
    duplicates: [],
    sourceKeys,
    detectedColumns,
    crs: { assumed: "EPSG:4326", note: CRS_NOTE },
  };
}

export function previewAssetImport(input: {
  format: ImportFormat;
  text: string;
  fileName?: string;
  columns?: ImportColumnMap;
}): ImportPreview {
  const issues: ImportRowIssue[] = [];
  const valid: ParsedImportAsset[] = [];
  const crs = { assumed: "EPSG:4326" as const, note: CRS_NOTE };

  if (input.format === "CSV") {
    const parsed = parseCsv(input.text);
    if (parsed.error) return emptyPreview("CSV", parsed.error);
    const detectedColumns = resolveColumnMap(parsed.headers, input.columns);
    const sourceKeys = parsed.headers;
    for (const required of REQUIRED_IMPORT_COLUMNS) {
      if (!detectedColumns[required]) {
        const label = required === "code" ? "an asset identifier" : `an asset ${required}`;
        issues.push({
          row: 0,
          message: `No column is mapped to ${label}. Map a source column to "${required}" before staging. Found columns: ${parsed.headers.join(", ") || "none"}.`,
        });
      }
    }
    const records = parsed.records.slice(0, MAX_ROWS);
    if (parsed.records.length > MAX_ROWS) {
      issues.push({ row: 0, message: `Only the first ${MAX_ROWS} rows were previewed.` });
    }
    // Duplicate codes are reported even when the rows themselves are invalid,
    // so a file with two broken copies of the same code still flags the clash.
    const seenCodes: { row: number; code: string }[] = [];
    records.forEach((record, index) => {
      const normalized = normalizeRecord(record, detectedColumns);
      const code = clean(normalized.code);
      if (code) seenCodes.push({ row: index + 2, code });
      const row = validateRow(normalized, index + 2, issues);
      if (row) valid.push(row);
    });
    return { format: "CSV", rowCount: records.length, valid, issues, duplicates: findDuplicates(seenCodes), sourceKeys, detectedColumns, crs };
  }

  if (input.format === "KML") {
    const parsed = parseKml(input.text);
    if (parsed.error) return emptyPreview("KML", parsed.error);
    const propertyKeys = [...new Set(parsed.placemarks.flatMap((placemark) => Object.keys(placemark.properties)))];
    const sourceKeys = [...(propertyKeys.length ? propertyKeys : []), "name", "coordinates"];
    const detectedColumns = resolveColumnMap(sourceKeys, input.columns);
    if (!detectedColumns.code) {
      issues.push({
        row: 0,
        message: `No Placemark property is mapped to an asset identifier. Map a property to "code"; available properties: ${propertyKeys.join(", ") || "none"}.`,
      });
    }
    const sliced = parsed.placemarks.slice(0, MAX_ROWS);
    if (parsed.placemarks.length > MAX_ROWS) {
      issues.push({ row: 0, message: `Only the first ${MAX_ROWS} placemarks were previewed.` });
    }
    sliced.forEach((placemark, index) => {
      const record: Record<string, unknown> = { ...placemark.properties };
      if (placemark.name && record.name === undefined) record.name = placemark.name;
      const rawCoordinates = placemark.isLine ? placemark.lineString : placemark.coordinates;
      if (rawCoordinates) {
        const positions = parseKmlCoordinates(rawCoordinates);
        if (positions.length >= 2 && placemark.isLine) {
          record.route = positions.map(([longitude, latitude]) => `${longitude},${latitude}`).join(";");
        } else if (positions.length === 1) {
          record.longitude = String(positions[0][0]);
          record.latitude = String(positions[0][1]);
        } else if (positions.length > 1) {
          // A multi-point Point geometry is ambiguous; take the first vertex and say so.
          record.longitude = String(positions[0][0]);
          record.latitude = String(positions[0][1]);
          issues.push({ row: index + 1, message: "Placemark has multiple coordinates but is not a LineString; only the first position was used." });
        } else {
          issues.push({ row: index + 1, message: "Placemark coordinates could not be read as longitude,latitude." });
        }
      }
      const normalized = normalizeRecord(record, detectedColumns);
      const row = validateRow(normalized, index + 1, issues);
      if (row) valid.push(row);
    });
    return {
      format: "KML",
      rowCount: sliced.length,
      valid,
      issues,
      duplicates: findDuplicates(valid.map(({ row, code }) => ({ row, code }))),
      sourceKeys,
      detectedColumns,
      crs,
    };
  }

  let document: unknown;
  try {
    document = JSON.parse(input.text);
  } catch {
    return emptyPreview("GEOJSON", "File is not valid JSON.");
  }
  const features = (document as { features?: unknown[] })?.features;
  if (!Array.isArray(features)) {
    return emptyPreview("GEOJSON", "Expected a GeoJSON FeatureCollection with a features array.");
  }
  const propertyKeys = [...new Set(features.flatMap((feature) => {
    const properties = (feature as { properties?: Record<string, unknown> })?.properties;
    return properties && typeof properties === "object" ? Object.keys(properties) : [];
  }))];
  const sourceKeys = propertyKeys.length ? propertyKeys : ["code", "name", "type"];
  const detectedColumns = resolveColumnMap(sourceKeys, input.columns);
  if (!detectedColumns.code) {
    issues.push({
      row: 0,
      message: `No feature property is mapped to an asset identifier. Map a property to "code"; available properties: ${propertyKeys.join(", ") || "none"}.`,
    });
  }
  const sliced = features.slice(0, MAX_ROWS);
  if (features.length > MAX_ROWS) {
    issues.push({ row: 0, message: `Only the first ${MAX_ROWS} features were previewed.` });
  }
  sliced.forEach((feature, index) => {
    if (!feature || typeof feature !== "object") {
      issues.push({ row: index + 1, message: "Feature is not an object." });
      return;
    }
    const properties = ((feature as { properties?: unknown }).properties ?? {}) as Record<string, unknown>;
    const coords = featureCoordinates(feature as { geometry?: { type?: string; coordinates?: unknown } | null });
    const record: Record<string, unknown> = { ...properties };
    if (coords.latitude !== null && coords.longitude !== null) {
      record.latitude = String(coords.latitude);
      record.longitude = String(coords.longitude);
    }
    if (coords.route) {
      record.route = coords.route.map(([longitude, latitude]) => `${longitude},${latitude}`).join(";");
    }
    const row = validateRow(normalizeRecord(record, detectedColumns), index + 1, issues);
    if (row) valid.push(row);
  });
  return {
    format: "GEOJSON",
    rowCount: sliced.length,
    valid,
    issues,
    duplicates: findDuplicates(valid.map(({ row, code }) => ({ row, code }))),
    sourceKeys,
    detectedColumns,
    crs,
  };
}

function findDuplicates(rows: { row: number; code: string }[]): { row: number; code: string }[] {
  const seen = new Map<string, number>();
  const duplicates: { row: number; code: string }[] = [];
  for (const row of rows) {
    const key = row.code.toLowerCase();
    if (seen.has(key)) duplicates.push({ row: row.row, code: row.code });
    else seen.set(key, row.row);
  }
  return duplicates;
}

/** CSV template users can download before preparing an upload. */
export function importTemplateCsv(): string {
  const header = "code,name,type,status,ownership,strandCount,tubeCount,color,latitude,longitude,route,projectCode";
  const pointExample = "DEMO-FAT-09,Ajuwon FAT 09,FAT,PLANNED,UNKNOWN,,,,6.7042,3.6061,,DEMO-01";
  const cableExample = 'DEMO-CAB-09,Alagbole feeder 09,CABLE,PLANNED,OWNED,48,4,#19a8b8,,,"3.583,6.676;3.594,6.691;3.606,6.704",DEMO-01';
  return `${header}\n${pointExample}\n${cableExample}\n`;
}
