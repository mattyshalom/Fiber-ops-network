import { describe, expect, it } from "vitest";
import { importTemplateCsv, parseCsv, previewAssetImport } from "./staged-import";

describe("parseCsv", () => {
  it("handles quoted commas and escaped quotes", () => {
    const parsed = parseCsv('code,name\n"A1","Hello, ""World"""\nA2,Plain\n');
    expect(parsed.error).toBeUndefined();
    expect(parsed.records).toHaveLength(2);
    expect(parsed.records[0]).toEqual({ code: "A1", name: 'Hello, "World"' });
  });

  it("reports unterminated quotes", () => {
    expect(parseCsv('code\n"abc').error).toMatch(/Unterminated/);
  });
});

describe("previewAssetImport", () => {
  it("accepts valid CSV rows and flags bad ones per row", () => {
    const csv = [
      "code,name,type,status,ownership,strandCount,latitude,longitude,route,projectCode",
      "FAT-01,Test FAT,FAT,PLANNED,UNKNOWN,,6.7,3.6,,DEMO-01",
      ",Missing code,FAT,PLANNED,UNKNOWN,,6.7,3.6,,",
      "CAB-01,Test cable,CABLE,PLANNED,OWNED,,6.7,3.6,,",
      'CAB-02,Routed cable,CABLE,PLANNED,OWNED,48,,,"3.58,6.67;3.59,6.69",',
      'CAB-03,Bad cable,CABLE,PLANNED,OWNED,2000,,,"3.58,6.67;3.59,6.69",',
    ].join("\n");
    const preview = previewAssetImport({ format: "CSV", text: csv });
    expect(preview.rowCount).toBe(5);
    expect(preview.valid.map((row) => row.code)).toEqual(["FAT-01", "CAB-02"]);
    expect(preview.valid[1].route).toHaveLength(2);
    expect(preview.issues.map((issue) => issue.row)).toEqual([3, 4, 6, 6]);
  });

  it("detects in-file duplicate codes", () => {
    const csv = "code,name,type\nA-1,First,POP\nA-1,Second,POP\n";
    const preview = previewAssetImport({ format: "CSV", text: csv });
    expect(preview.duplicates).toEqual([{ row: 3, code: "A-1" }]);
  });

  it("parses GeoJSON point and cable features", () => {
    const text = JSON.stringify({
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: { code: "P-1", name: "PoP", type: "POP" }, geometry: { type: "Point", coordinates: [3.6, 6.7] } },
        { type: "Feature", properties: { code: "C-1", name: "Feeder", type: "CABLE", strandCount: 24 }, geometry: { type: "LineString", coordinates: [[3.6, 6.7], [3.61, 6.71]] } },
        { type: "Feature", properties: { code: "X", name: "Bad", type: "NOPE" }, geometry: null },
      ],
    });
    const preview = previewAssetImport({ format: "GEOJSON", text });
    expect(preview.rowCount).toBe(3);
    expect(preview.valid.map((row) => row.code)).toEqual(["P-1", "C-1"]);
    expect(preview.valid[0].latitude).toBeCloseTo(6.7);
    expect(preview.valid[1].route).toHaveLength(2);
    expect(preview.issues).toHaveLength(1);
  });

  it("rejects non-JSON and non-FeatureCollection payloads", () => {
    expect(previewAssetImport({ format: "GEOJSON", text: "nope" }).issues).toHaveLength(1);
    expect(previewAssetImport({ format: "GEOJSON", text: "{}" }).issues[0].message).toMatch(/FeatureCollection/);
  });

  it("ships a usable template", () => {
    expect(importTemplateCsv().split("\n")[0]).toContain("latitude,longitude");
  });
});

describe("column mapping", () => {
  it("stages a file whose headers match no alias once the caller maps them", () => {
    const csv = "Asset Ref,Label,Kind,East,North\nFAT-77,Mapped FAT,FAT,3.6,6.7\n";
    const preview = previewAssetImport({
      format: "CSV",
      text: csv,
      columns: { code: "Asset Ref", name: "Label", type: "Kind", longitude: "East", latitude: "North" },
    });
    expect(preview.issues).toEqual([]);
    expect(preview.valid[0]).toMatchObject({ code: "FAT-77", name: "Mapped FAT", type: "FAT" });
    expect(preview.valid[0].latitude).toBeCloseTo(6.7);
    expect(preview.detectedColumns.code).toBe("Asset Ref");
  });

  it("keeps a column unmapped when the caller asks for it explicitly", () => {
    // "id" is a code alias, so only an explicit null stops it being used.
    const csv = "id,name,type,latitude,longitude\nLEGACY-1,Real FAT,FAT,6.7,3.6\n";
    const mapped = previewAssetImport({ format: "CSV", text: csv });
    expect(mapped.valid.map((row) => row.code)).toEqual(["LEGACY-1"]);

    const unmapped = previewAssetImport({ format: "CSV", text: csv, columns: { code: null } });
    expect(unmapped.detectedColumns.code).toBeUndefined();
    expect(unmapped.valid).toHaveLength(0);
    expect(unmapped.issues[0].message).toMatch(/No column is mapped to an asset identifier/);
  });

  it("accepts a WKT LINESTRING in the route column", () => {
    const csv = "code,name,type,strandCount,route\nCAB-W1,WKT feeder,CABLE,24,\"LINESTRING (3.58 6.67, 3.59 6.69)\"\n";
    const preview = previewAssetImport({ format: "CSV", text: csv });
    expect(preview.issues).toEqual([]);
    expect(preview.valid[0].route).toEqual([[3.58, 6.67], [3.59, 6.69]]);
    expect(preview.valid[0].longitude).toBeCloseTo(3.58);
  });

  it("reads KML placemarks, point geometry, and line strings", () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?><kml><Document>
      <Placemark><name>PoP One</name>
        <ExtendedData>
          <Data name="code"><value>K-POP-1</value></Data>
          <Data name="type"><value>POP</value></Data>
        </ExtendedData>
        <Point><coordinates>3.60,6.70,0</coordinates></Point>
      </Placemark>
      <Placemark><name>Feeder</name>
        <ExtendedData>
          <Data name="code"><value>K-CAB-1</value></Data>
          <Data name="type"><value>CABLE</value></Data>
          <Data name="strandCount"><value>24</value></Data>
        </ExtendedData>
        <LineString><coordinates>3.60,6.70,0 3.61,6.71,0</coordinates></LineString>
      </Placemark>
    </Document></kml>`;
    const preview = previewAssetImport({ format: "KML", text: kml });
    expect(preview.valid.map((row) => row.code)).toEqual(["K-POP-1", "K-CAB-1"]);
    expect(preview.valid[0].name).toBe("PoP One");
    expect(preview.valid[0].latitude).toBeCloseTo(6.7);
    expect(preview.valid[1].route).toHaveLength(2);
    expect(preview.valid[1].strandCount).toBe(24);
  });
});
