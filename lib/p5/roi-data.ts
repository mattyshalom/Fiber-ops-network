import { geometryToKml, xmlValue } from "@/lib/kml";
import { computeRoi, homesPassedFromFats, isAccessTerminal, readRoiAssumptions, type CostInput, type RoiAssumptions, type RoiReport } from "@/lib/p5/roi";
import { prisma } from "@/lib/prisma";
import { cableLength } from "@/lib/service-trace";

/** Load a project's inputs (scoped to the organization) and compute its ROI report. */

type ProjectAsset = { id: string; code: string; name: string; type: string; status: string; geometry: unknown; properties: unknown };
export type ProjectRoi = {
  project: { id: string; code: string; name: string; status: string };
  report: RoiReport;
  /** Saved assumptions exactly as stored (null = all defaults). */
  savedAssumptions: unknown;
  boq: { version: number; empty: boolean } | null;
  assets: ProjectAsset[];
  fatHomes: Map<string, number>;
};

type BoqLine = { quantity?: unknown; unitCost?: unknown };
const lineTotal = (lines: unknown) =>
  Array.isArray(lines) ? (lines as BoqLine[]).reduce((sum, l) => sum + Math.max(0, Number(l?.quantity) || 0) * Math.max(0, Number(l?.unitCost) || 0), 0) : 0;

export async function loadProjectRoi(organizationId: string, projectId: string, assumptionsOverride?: RoiAssumptions): Promise<ProjectRoi | null> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, organizationId },
    select: {
      id: true, code: true, name: true, status: true, roiAssumptions: true,
      projectBoqs: { orderBy: { version: "desc" }, take: 1, select: { version: true, items: true } },
    },
  });
  if (!project) return null;
  const assets = await prisma.asset.findMany({
    where: { organizationId, projectId, status: { not: "RETIRED" } },
    select: { id: true, code: true, name: true, type: true, status: true, geometry: true, properties: true },
    orderBy: { code: "asc" },
  });
  const fats = assets.filter(isAccessTerminal);
  const portCounts = fats.length
    ? await prisma.fatPort.groupBy({ by: ["fatId"], where: { organizationId, fatId: { in: fats.map((f) => f.id) } }, _count: { _all: true } })
    : [];
  const portsByFat = new Map(portCounts.map((row) => [row.fatId, row._count._all]));
  const fatInputs = fats.map((f) => ({ id: f.id, portCapacity: (f.properties as { portCapacity?: unknown } | null)?.portCapacity, recordedPorts: portsByFat.get(f.id) ?? 0 }));

  const assumptions = assumptionsOverride ?? readRoiAssumptions(project.roiAssumptions);
  const homesPassed = homesPassedFromFats(fatInputs, assumptions.homesPassedOverride);
  const fatHomes = new Map(fatInputs.map((f) => {
    const capacity = Number(f.portCapacity);
    return [f.id, Number.isFinite(capacity) && capacity > 0 ? Math.floor(capacity) : f.recordedPorts];
  }));

  const latest = project.projectBoqs[0] ?? null;
  const items = (latest?.items ?? {}) as Record<string, unknown>;
  const labor = Number(items.laborCost) > 0 ? Number(items.laborCost) : Math.max(0, Number(items.laborHours) || 0) * Math.max(0, Number(items.laborRate) || 0);
  const parts = {
    cables: lineTotal(items.cables),
    equipment: lineTotal(items.splitters) + lineTotal(items.closures) + lineTotal(items.materials),
    labor,
    permits: lineTotal(items.permits),
  };
  const currency = typeof items.currency === "string" && items.currency.trim() ? items.currency.trim() : "NGN";
  const boqHasCosts = Object.values(parts).some((v) => v > 0);
  let cost: CostInput;
  if (latest && boqHasCosts) {
    cost = { source: "BOQ", boqVersion: latest.version, currency, ...parts };
  } else {
    const km = assets.filter((a) => a.type === "CABLE").reduce((sum, c) => sum + (cableLength({ geometry: c.geometry as never, properties: c.properties as never }).lengthMeters ?? 0), 0) / 1000;
    cost = { source: "ESTIMATE", currency, cableKm: km };
  }
  const report = computeRoi(assumptions, homesPassed, cost);
  if (latest && !boqHasCosts) report.notes.unshift(`The latest BOQ (version ${latest.version}) has no costs, so construction is estimated.`);

  return {
    project: { id: project.id, code: project.code, name: project.name, status: project.status },
    report,
    savedAssumptions: project.roiAssumptions,
    boq: latest ? { version: latest.version, empty: !boqHasCosts } : null,
    assets,
    fatHomes,
  };
}

// ---------------------------------------------------------------------------
// KMZ: the project's network for Google Earth, with the ROI summary attached.
// ---------------------------------------------------------------------------

const money = (amount: number, currency: string) => `${currency} ${Math.round(amount).toLocaleString("en-US")}`;

/** KML colours are aabbggrr. */
const STYLES = `
  <Style id="pop"><IconStyle><color>ffc47832</color><scale>1.2</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_square.png</href></Icon></IconStyle></Style>
  <Style id="fat"><IconStyle><color>ff75a617</color><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle></Style>
  <Style id="box"><IconStyle><color>ffbf658d</color><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle></Style>
  <Style id="cable"><LineStyle><color>ffb8a819</color><width>3</width></LineStyle></Style>`;

export function buildRoiKml({ project, report, assets, fatHomes }: ProjectRoi, generatedAt = new Date()): string {
  const r = report;
  const rows: Array<[string, string]> = [
    ["Homes passed", `${r.homesPassed.value.toLocaleString("en-US")} (${r.homesPassed.source === "OVERRIDE" ? "planner figure" : "FAT port capacity"})`],
    ["Take-up", `${r.assumptions.takeUpPct}% → ${r.subscribersAtFullTakeUp.toLocaleString("en-US")} subscribers${r.assumptions.rampMonths ? ` over ${r.assumptions.rampMonths} months` : ""}`],
    ["ARPU", `${money(r.assumptions.arpuPerMonth, r.currency)} / month`],
    [`Revenue (${r.assumptions.horizonMonths} months)`, money(r.totalRevenue, r.currency)],
    [`Total cost (${r.costSource === "BOQ" ? "BOQ" : "estimated"} + ${r.assumptions.contingencyPct}% contingency)`, money(r.totalCost, r.currency)],
    ["Net return", money(r.netRoi, r.currency)],
    ["Payback", r.paybackYears === null ? "Not within the horizon" : `${r.paybackYears} years (month ${r.paybackMonths})`],
  ];
  // Google Earth renders description HTML after XML unescaping.
  const summaryHtml = `<h3>${xmlValue(project.code)} · ${xmlValue(project.name)}</h3><table border="1" cellpadding="4" cellspacing="0">${rows.map(([k, v]) => `<tr><th align="left">${xmlValue(k)}</th><td>${xmlValue(v)}</td></tr>`).join("")}</table><p><small>${r.notes.map(xmlValue).join("<br/>")}</small></p><p><small>Generated ${xmlValue(generatedAt.toISOString())} by ThinkNet FiberOps.</small></p>`;

  const placemarks = assets.map((asset) => {
    const geometry = geometryToKml(asset.geometry);
    if (!geometry) return "";
    const terminal = isAccessTerminal(asset);
    const style = asset.type === "POP" ? "pop" : terminal ? "fat" : asset.type === "CABLE" ? "cable" : "box";
    const homes = terminal ? fatHomes.get(asset.id) ?? 0 : null;
    const description = `${asset.type} · ${asset.status}${homes !== null ? ` · ${homes} homes (ports)` : ""}`;
    return `<Placemark><name>${xmlValue(asset.name || asset.code)}</name><styleUrl>#${style}</styleUrl><description>${xmlValue(description)}</description><ExtendedData><Data name="code"><value>${xmlValue(asset.code)}</value></Data><Data name="type"><value>${xmlValue(asset.type)}</value></Data><Data name="status"><value>${xmlValue(asset.status)}</value></Data>${homes !== null ? `<Data name="homesPassed"><value>${homes}</value></Data>` : ""}</ExtendedData>${geometry}</Placemark>`;
  }).filter(Boolean).join("\n    ");

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
  <name>${xmlValue(`${project.code} · ${project.name} — ROI forecast`)}</name>
  <description>${xmlValue(summaryHtml)}</description>${STYLES}
  <Folder>
    <name>Network (${assets.length} assets)</name>
    ${placemarks}
  </Folder>
</Document>
</kml>`;
}
