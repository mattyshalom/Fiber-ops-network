import type { Prisma } from "@prisma/client";
import { lineLengthMeters } from "@/lib/coordinates";
import type { ServiceTraceStep } from "@/lib/fiber-graph";
import type { BudgetPathElement, CableLengthBasis } from "@/lib/optical-budget";

/**
 * Shared by the connection-trace API and the P5 SLA forecast job so both
 * build the optical budget from a traced route in exactly the same way.
 */

export type CableForBudget = { geometry: Prisma.JsonValue; properties: Prisma.JsonValue };

/** Best available cable length: measured, then installed, then map geometry. */
export function cableLength(cable: CableForBudget | undefined): { lengthMeters: number | null; lengthBasis: CableLengthBasis } {
  if (!cable) return { lengthMeters: null, lengthBasis: "UNKNOWN" };
  const properties = cable.properties as Record<string, unknown> | null;
  const measured = properties?.measuredOpticalLengthM;
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) return { lengthMeters: measured, lengthBasis: "MEASURED" };
  const installed = properties?.installedLengthM;
  if (typeof installed === "number" && Number.isFinite(installed) && installed > 0) return { lengthMeters: installed, lengthBasis: "INSTALLED" };
  const geometry = cable.geometry as { type?: string; coordinates?: unknown } | null;
  if (geometry?.type === "LineString" && Array.isArray(geometry.coordinates)) {
    const length = lineLengthMeters(geometry.coordinates as [number, number][]);
    if (length > 0) return { lengthMeters: length, lengthBasis: "GEODETIC" };
  }
  return { lengthMeters: null, lengthBasis: "UNKNOWN" };
}

/** Cable ids referenced by a traced route, for loading their lengths. */
export function routeCableIds(route: ServiceTraceStep[]): string[] {
  return Array.from(new Set(route.filter((step) => step.kind === "CABLE" && step.cableId).map((step) => step.cableId!)));
}

/** Convert a traced route into optical-budget path elements. */
export function buildBudgetPath(route: ServiceTraceStep[], cableById: Map<string, CableForBudget>): BudgetPathElement[] {
  const path: BudgetPathElement[] = [];
  for (const step of route) {
    if (step.kind === "CABLE" && step.cableId) {
      path.push({ kind: "CABLE", label: step.label, ...cableLength(cableById.get(step.cableId)) });
    } else if (step.kind === "SPLICE") {
      path.push({ kind: "SPLICE", label: step.label });
    } else if (step.kind === "SPLITTER" && typeof step.splitterRatio === "number") {
      path.push({ kind: "SPLITTER", label: step.label, ratio: step.splitterRatio });
    }
  }
  return path;
}
