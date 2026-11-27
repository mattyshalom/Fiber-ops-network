import { lineLengthMeters } from "@/lib/coordinates";
import type { CableLengthBasis } from "@/lib/optical-budget";

/**
 * Walk the documented fiber an OTDR was launched into, as an ordered list of
 * strand segments with cumulative distances, so trace distances can be placed
 * on the map. Pure: callers load the topology.
 *
 * From the launch strand end the walk crosses the strand to its far end, then
 * follows exactly one commissioned splice to the next strand, and repeats. It
 * stops at: no splice (end of records), more than one splice on an end
 * (ambiguous records), a splitter input (light divides; events beyond are
 * ambiguous), a cable with unknown length, or a loop. Entering a splitter from
 * an output continues to its input, which is unambiguous.
 */

export type PathEndpoint = {
  id: string;
  strandId: string;
  end: string;
  cableId: string;
  cableCode: string;
  strandNumber: number;
  box: { id: string; code: string; name: string; point: [number, number] | null } | null;
};
export type PathConnection = { endpointAId: string; endpointBId: string; status: string };
export type PathSplitter = { name: string; ratio: number; status: string; inputEndpointId: string; outputs: { endpointId: string | null }[] };
export type PathCable = { id: string; code: string; line: [number, number][] | null; lengthM: number | null; lengthBasis: CableLengthBasis };

/** How the cable's map line was matched to the direction of travel. */
export type Orientation = "BOX" | "ASSUMED_A_START" | "NONE";

export type FiberSegment = {
  cableId: string;
  cableCode: string;
  strandId: string;
  strandNumber: number;
  entryEndpointId: string;
  exitEndpointId: string;
  entryBox: { id: string; code: string; name: string } | null;
  exitBox: { id: string; code: string; name: string } | null;
  /** Optical distance from the launch point at which this segment starts. */
  startM: number;
  lengthM: number | null;
  lengthBasis: CableLengthBasis;
  /** Map line oriented in the direction of travel (entry → exit). */
  line: [number, number][] | null;
  orientation: Orientation;
  /** A splitter crossed (output → input) at the start of this segment. */
  viaSplitter: { name: string; ratio: number } | null;
};

export type PathStopReason = "END_OF_RECORDS" | "AMBIGUOUS_SPLICES" | "SPLITTER" | "UNKNOWN_LENGTH" | "LOOP" | "MISSING_STRAND_END";

export type FiberPath = {
  segments: FiberSegment[];
  /** Distance to the end of the last segment with a known length. */
  documentedLengthM: number;
  stop: { reason: PathStopReason; detail: string };
};

const MAX_SEGMENTS = 500;

export function buildFiberPath(
  launchEndpointId: string,
  endpoints: PathEndpoint[],
  connections: PathConnection[],
  splitters: PathSplitter[],
  cables: PathCable[],
): FiberPath {
  const byId = new Map(endpoints.map((e) => [e.id, e]));
  const byStrand = new Map<string, PathEndpoint[]>();
  for (const e of endpoints) byStrand.set(e.strandId, [...(byStrand.get(e.strandId) ?? []), e]);
  const cableById = new Map(cables.map((c) => [c.id, c]));
  const splices = new Map<string, string[]>();
  for (const c of connections) {
    if (c.status !== "COMMISSIONED") continue;
    splices.set(c.endpointAId, [...(splices.get(c.endpointAId) ?? []), c.endpointBId]);
    splices.set(c.endpointBId, [...(splices.get(c.endpointBId) ?? []), c.endpointAId]);
  }
  const live = splitters.filter((s) => s.status === "COMMISSIONED");
  const splitterByInput = new Map(live.map((s) => [s.inputEndpointId, s]));
  const splitterByOutput = new Map(live.flatMap((s) => s.outputs.filter((o) => o.endpointId).map((o) => [o.endpointId!, s] as const)));

  const segments: FiberSegment[] = [];
  const visited = new Set<string>();
  let current = byId.get(launchEndpointId);
  let distance = 0;
  let viaSplitter: FiberSegment["viaSplitter"] = null;
  const done = (reason: PathStopReason, detail: string): FiberPath => ({ segments, documentedLengthM: round3(distance), stop: { reason, detail } });

  if (!current) return done("MISSING_STRAND_END", "The launch strand end was not found.");

  while (segments.length < MAX_SEGMENTS) {
    if (visited.has(current.id)) return done("LOOP", `The records loop back to ${label(current)}.`);
    visited.add(current.id);
    const exit = (byStrand.get(current.strandId) ?? []).find((e) => e.id !== current!.id);
    if (!exit) return done("MISSING_STRAND_END", `${label(current)} has no recorded far end.`);
    visited.add(exit.id);

    const cable = cableById.get(current.cableId);
    const { line, orientation } = orient(cable?.line ?? null, current, exit);
    segments.push({
      cableId: current.cableId,
      cableCode: current.cableCode,
      strandId: current.strandId,
      strandNumber: current.strandNumber,
      entryEndpointId: current.id,
      exitEndpointId: exit.id,
      entryBox: boxRef(current),
      exitBox: boxRef(exit),
      startM: round3(distance),
      lengthM: cable?.lengthM ?? null,
      lengthBasis: cable?.lengthBasis ?? "UNKNOWN",
      line,
      orientation,
      viaSplitter,
    });
    viaSplitter = null;
    if (cable?.lengthM == null) return done("UNKNOWN_LENGTH", `${current.cableCode} has no measured, installed or mapped length, so distances beyond its start cannot be placed.`);
    distance += cable.lengthM;

    const splitterIn = splitterByInput.get(exit.id);
    if (splitterIn) return done("SPLITTER", `The fiber enters splitter ${splitterIn.name} (1:${splitterIn.ratio}) at ${exit.box?.name ?? label(exit)}; events beyond it could be on any of its outputs.`);

    const splitterOut = splitterByOutput.get(exit.id);
    let next: PathEndpoint | undefined;
    if (splitterOut) {
      next = byId.get(splitterOut.inputEndpointId);
      viaSplitter = { name: splitterOut.name, ratio: splitterOut.ratio };
    } else {
      const partners = splices.get(exit.id) ?? [];
      if (!partners.length) return done("END_OF_RECORDS", `No commissioned splice continues from ${label(exit)}${exit.box ? ` at ${exit.box.name}` : ""}.`);
      if (partners.length > 1) return done("AMBIGUOUS_SPLICES", `${label(exit)} has ${partners.length} commissioned splices; fix the records to locate events beyond it.`);
      next = byId.get(partners[0]);
    }
    if (!next) return done("MISSING_STRAND_END", `The continuation from ${label(exit)} is not in this organization's records.`);
    current = next;
  }
  return done("LOOP", `Stopped after ${MAX_SEGMENTS} segments.`);
}

/** Orient a cable line entry → exit using box positions, else assume end A is the line start. */
export function orient(line: [number, number][] | null, entry: PathEndpoint, exit: PathEndpoint): { line: [number, number][] | null; orientation: Orientation } {
  if (!line || line.length < 2) return { line: null, orientation: "NONE" };
  const first = line[0];
  const last = line[line.length - 1];
  const reversed = () => [...line].reverse();
  const entryPoint = entry.box?.point;
  const exitPoint = exit.box?.point;
  if (entryPoint) return { line: gap(entryPoint, first) <= gap(entryPoint, last) ? line : reversed(), orientation: "BOX" };
  if (exitPoint) return { line: gap(exitPoint, last) <= gap(exitPoint, first) ? line : reversed(), orientation: "BOX" };
  return { line: entry.end === "B" ? reversed() : line, orientation: "ASSUMED_A_START" };
}

/** Point `meters` along a [lng, lat] polyline (clamped to its ends). */
export function pointAlongLine(line: [number, number][], meters: number): [number, number] {
  if (meters <= 0) return line[0];
  let remaining = meters;
  for (let i = 1; i < line.length; i += 1) {
    const piece = lineLengthMeters([line[i - 1], line[i]]);
    if (remaining <= piece && piece > 0) {
      const f = remaining / piece;
      return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * f, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * f];
    }
    remaining -= piece;
  }
  return line[line.length - 1];
}

const gap = (a: [number, number], b: [number, number]) => lineLengthMeters([a, b]);
const label = (e: PathEndpoint) => `${e.cableCode} F${String(e.strandNumber).padStart(2, "0")} end ${e.end}`;
const boxRef = (e: PathEndpoint) => (e.box ? { id: e.box.id, code: e.box.code, name: e.box.name } : null);
const round3 = (value: number) => Math.round(value * 1000) / 1000;
