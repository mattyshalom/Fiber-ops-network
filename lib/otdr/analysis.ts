import { lineLengthMeters } from "@/lib/coordinates";
import type { ServiceTraceStep } from "@/lib/fiber-graph";
import { pointAlongLine, type FiberPath, type FiberSegment } from "@/lib/otdr/path";
import type { OtdrEvent } from "@/lib/otdr/types";

/**
 * Turn OTDR events into located findings. Pure.
 */

// ---------------------------------------------------------------------------
// Locating a distance on the documented path
// ---------------------------------------------------------------------------

export type EventLocation =
  | {
      status: "LOCATED";
      segmentIndex: number;
      cableId: string;
      cableCode: string;
      strandId: string;
      strandNumber: number;
      /** Metres along this cable from where the light entered it. */
      offsetM: number;
      /** Metres left to the cable's far end. */
      remainingM: number;
      fromBox: FiberSegment["entryBox"];
      toBox: FiberSegment["exitBox"];
      point: [number, number] | null;
      notes: string[];
    }
  | { status: "BEYOND_RECORDS" | "UNKNOWN_LENGTH" | "NO_PATH"; detail: string; cableCode?: string };

export function locateDistance(path: FiberPath, distanceM: number): EventLocation {
  if (!path.segments.length) return { status: "NO_PATH", detail: "No documented fiber starts at the launch point." };
  const index = path.segments.findIndex((s) => s.lengthM !== null && distanceM >= s.startM && distanceM <= s.startM + s.lengthM);
  if (index < 0) {
    const last = path.segments[path.segments.length - 1];
    if (last.lengthM === null && distanceM >= last.startM) {
      return { status: "UNKNOWN_LENGTH", cableCode: last.cableCode, detail: `${round1(distanceM - last.startM)} m into ${last.cableCode}, whose length is not recorded.` };
    }
    const excess = round1(distanceM - path.documentedLengthM);
    const tolerance = Math.max(DEFAULT_FAULT_RULES.prematureEndToleranceM, (path.documentedLengthM * DEFAULT_FAULT_RULES.prematureEndTolerancePct) / 100);
    if (excess <= tolerance && last.exitBox && path.stop.reason === "END_OF_RECORDS") {
      // A small overshoot is normal (slack, length rounding): the fiber ends at the last box.
      return { status: "BEYOND_RECORDS", detail: `At ${last.exitBox.name}, the end of the documented fiber (${excess} m longer than recorded, within tolerance)` };
    }
    return { status: "BEYOND_RECORDS", detail: `${excess} m beyond the end of the documented path (${path.stop.detail})` };
  }
  const s = path.segments[index];
  const length = s.lengthM as number;
  const offsetM = round1(distanceM - s.startM);
  const notes: string[] = [];
  let point: [number, number] | null = null;
  if (s.line) {
    const lineLength = lineLengthMeters(s.line);
    point = pointAlongLine(s.line, length > 0 ? (offsetM / length) * lineLength : 0);
  } else {
    notes.push(`${s.cableCode} has no map line, so the position is described but not plotted.`);
  }
  if (s.lengthBasis === "GEODETIC") notes.push(`${s.cableCode} length is taken from the map line; installed slack can shift the real position by a few percent.`);
  if (s.lengthBasis === "INSTALLED") notes.push(`${s.cableCode} uses installed length, not measured optical length.`);
  if (s.orientation === "ASSUMED_A_START") notes.push(`Neither end of ${s.cableCode} is attached to a located box; direction assumes end A is where the line was drawn from.`);
  return {
    status: "LOCATED",
    segmentIndex: index,
    cableId: s.cableId,
    cableCode: s.cableCode,
    strandId: s.strandId,
    strandNumber: s.strandNumber,
    offsetM,
    remainingM: round1(length - offsetM),
    fromBox: s.entryBox,
    toBox: s.exitBox,
    point,
    notes,
  };
}

const AT_BOX_M = 1;

/** Human description, e.g. "CAB-01 F03, 340 m from Closure 1 (160 m before FAT 2)" or "At Closure 1 (end of CAB-01 F03)". */
export function describeLocation(location: EventLocation): string {
  if (location.status !== "LOCATED") return location.detail;
  const strand = `${location.cableCode} F${String(location.strandNumber).padStart(2, "0")}`;
  // Within a metre of a box, say "at the box" — splices and connectors usually sit there.
  if (location.remainingM <= AT_BOX_M && location.toBox) return `At ${location.toBox.name} (end of ${strand})`;
  if (location.offsetM <= AT_BOX_M && location.fromBox) return `At ${location.fromBox.name} (start of ${strand})`;
  const from = location.fromBox ? ` from ${location.fromBox.name}` : " from the start of the cable";
  const to = location.toBox ? ` (${location.remainingM} m before ${location.toBox.name})` : "";
  return `${strand}, ${location.offsetM} m${from}${to}`;
}

// ---------------------------------------------------------------------------
// Fault detection
// ---------------------------------------------------------------------------

export type FaultRules = {
  /** An event with loss above this is a fault. */
  lossThresholdDb: number;
  /** Fiber ending this much before the documented end is a break: max(metres, percent of length). */
  prematureEndToleranceM: number;
  prematureEndTolerancePct: number;
  /**
   * "Needs attention" limits below fault level (TIA-568 maxima): splices and
   * bends above spliceLimitDb, connectors and other reflective events above
   * connectorLimitDb.
   */
  spliceLimitDb: number;
  connectorLimitDb: number;
};

export const DEFAULT_FAULT_RULES: FaultRules = {
  lossThresholdDb: 1.0,
  prematureEndToleranceM: 50,
  prematureEndTolerancePct: 2,
  spliceLimitDb: 0.3,
  connectorLimitDb: 0.75,
};

export type FaultReason = "MARKED_FAULT" | "HIGH_LOSS" | "PREMATURE_END";
export type FaultFinding = { eventIndex: number; reason: FaultReason; detail: string };
/** Loss above the normal limit for its event type, but not a fault. */
export type AttentionFinding = { eventIndex: number; limitDb: number; detail: string };

const SPLICE_LIKE = new Set(["splice", "bend"]);
const CONNECTOR_LIKE = new Set(["connector", "reflective"]);

/** The "needs attention" loss limit for an event type, or null if none applies. */
export function attentionLimitDb(type: OtdrEvent["type"], rules: FaultRules = DEFAULT_FAULT_RULES): number | null {
  if (SPLICE_LIKE.has(type)) return rules.spliceLimitDb;
  if (CONNECTOR_LIKE.has(type)) return rules.connectorLimitDb;
  return null;
}

/**
 * `expectedEndM` is the documented fiber length when the path walk reached a
 * genuine end of records (not a splitter or unknown length); otherwise null.
 */
export function findFaults(
  events: OtdrEvent[],
  expectedEndM: number | null,
  rules: FaultRules = DEFAULT_FAULT_RULES,
): { faults: FaultFinding[]; attention: AttentionFinding[]; warnings: string[] } {
  const faults: FaultFinding[] = [];
  const attention: AttentionFinding[] = [];
  const warnings: string[] = [];
  for (const event of events) {
    if (event.type === "fault" || event.type === "break") {
      faults.push({ eventIndex: event.index, reason: "MARKED_FAULT", detail: `Marked "${event.rawType}" by the OTDR${event.lossDb !== null ? ` (${event.lossDb} dB)` : ""}.` });
    } else if (event.type !== "end" && event.lossDb !== null && event.lossDb > rules.lossThresholdDb) {
      faults.push({ eventIndex: event.index, reason: "HIGH_LOSS", detail: `${event.lossDb} dB ${event.type} loss exceeds ${rules.lossThresholdDb} dB.` });
    } else {
      const limit = attentionLimitDb(event.type, rules);
      if (limit !== null && event.lossDb !== null && event.lossDb > limit) {
        const kind = SPLICE_LIKE.has(event.type) ? "splice" : "connector";
        attention.push({ eventIndex: event.index, limitDb: limit, detail: `${event.lossDb} dB is above the ${limit} dB ${kind} limit${kind === "splice" ? " — consider re-splicing" : " — clean or re-terminate the connector"}.` });
      }
    }
  }
  const end = [...events].reverse().find((e) => e.type === "end");
  if (end && expectedEndM !== null) {
    const tolerance = Math.max(rules.prematureEndToleranceM, (expectedEndM * rules.prematureEndTolerancePct) / 100);
    const shortBy = expectedEndM - end.distanceM;
    if (shortBy > tolerance && !faults.some((f) => f.eventIndex === end.index)) {
      faults.push({ eventIndex: end.index, reason: "PREMATURE_END", detail: `The fiber ends ${round1(shortBy)} m before the documented end (${round1(expectedEndM)} m) — likely a break.` });
    } else if (-shortBy > tolerance) {
      warnings.push(`The trace runs ${round1(-shortBy)} m beyond the documented fiber (${round1(expectedEndM)} m); the records may be incomplete or cable lengths understated.`);
    }
  }
  faults.sort((a, b) => a.eventIndex - b.eventIndex);
  return { faults, attention, warnings };
}

// ---------------------------------------------------------------------------
// Affected services
// ---------------------------------------------------------------------------

export type CustomerRoute = { customer: { id: string; accountRef: string; name: string }; route: ServiceTraceStep[] };

/**
 * AFFECTED: the customer's service runs on the faulted strand.
 * AT_RISK:  it runs on another strand of the same cable (exposed if the cable is cut).
 */
export function classifyCustomers(fault: { cableId: string; strandId: string }, routes: CustomerRoute[]) {
  const affected: CustomerRoute["customer"][] = [];
  const atRisk: CustomerRoute["customer"][] = [];
  for (const { customer, route } of routes) {
    const cables = route.filter((step) => step.kind === "CABLE");
    if (cables.some((step) => step.strandId === fault.strandId)) affected.push(customer);
    else if (cables.some((step) => step.cableId === fault.cableId)) atRisk.push(customer);
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return { affected: affected.sort(byName), atRisk: atRisk.sort(byName) };
}

const round1 = (value: number) => Math.round(value * 10) / 10;
