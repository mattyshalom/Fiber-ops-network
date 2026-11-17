import { MAX_OTDR_EVENTS, OtdrParseError, type OtdrEvent, type OtdrEventType, type ParsedOtdrTrace } from "@/lib/otdr/types";

/**
 * Parse an OTDR event table exported as text or CSV.
 *
 *   # OTDR Trace
 *   # wavelength_nm: 1550
 *   # Event Type  Distance(m)  Loss(dB)  Reflectance(dB)
 *   splice      1230.5       0.08
 *   connector   4570         0.35      -45
 *   fault       7820         1.20
 *   end         9015.2
 *
 * - Delimiter: comma, tab, or runs of spaces (detected from the header).
 * - Header: the first line mentioning "distance"; a leading "#" is allowed.
 *   The distance column MUST state its unit — m or km — because a unit
 *   mix-up would misplace a fault by a factor of 1,000.
 * - Columns recognised: type, distance, loss, reflectance. Others are ignored.
 * - "#" lines are comments; "wavelength: 1550" in a comment sets the wavelength.
 * - Distances must not decrease from one event to the next.
 */
export function parseOtdrText(content: string): ParsedOtdrTrace {
  const lines = content.replace(/^﻿/, "").split(/\r?\n/);
  const warnings: string[] = [];
  let wavelengthNm: number | null = null;

  let headerLine = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const wavelength = /wavelength[^:=\d]*[:=]?\s*(\d{3,4})\s*(nm)?/i.exec(lines[i]);
    if (wavelength && lines[i].trim().startsWith("#")) wavelengthNm = Number(wavelength[1]);
    if (DISTANCE_HEADER.test(lines[i])) { headerLine = i; break; }
  }
  if (headerLine < 0) throw new OtdrParseError("No header row found. Add a header naming the columns, e.g. \"Event Type, Distance(m), Loss(dB)\".");

  const headerText = lines[headerLine].trim().replace(/^#\s*/, "")
    .replace(/event\s+type/i, "event_type")
    .replace(/\s+([([])/g, "$1"); // "Distance (m)" → "Distance(m)" so spaced headers stay one column
  const delimiter = headerText.includes(",") ? "," : headerText.includes("\t") ? "\t" : "spaces";
  const split = (line: string) => (delimiter === "spaces" ? line.trim().split(/\s+/) : line.split(delimiter).map((cell) => cell.trim()));
  const header = mergeUnitTokens(split(headerText), delimiter === "spaces").map((cell) => cell.toLowerCase());

  const find = (pattern: RegExp) => header.findIndex((cell) => pattern.test(cell));
  const typeCol = find(/^(event_?type|type|event)$/);
  const distanceCol = find(/^dis(t|\.|_|\(|$)/);
  const lossCol = find(/^(event_?|splice_?)?loss/);
  const reflectanceCol = find(/^(refl|return)/);
  // "Return dB" (return loss) is reported as a positive magnitude; reflectance is its negative.
  const reflectanceIsReturnLoss = reflectanceCol >= 0 && header[reflectanceCol].startsWith("return");
  if (typeCol < 0) throw new OtdrParseError("No event type column. Name it \"Type\" or \"Event Type\".", headerLine + 1);
  const distanceHeader = header[distanceCol];
  const unit = /km/.test(distanceHeader) ? "km" : /(\(m\)|\[m\]|_m$|\sm$|^distance_?m$)/.test(distanceHeader) ? "m" : null;
  if (!unit) {
    throw new OtdrParseError(`The distance column "${distanceHeader}" must state its unit, e.g. "Distance(m)" or "distance_km".`, headerLine + 1);
  }
  const toMetres = unit === "km" ? 1000 : 1;

  const events: OtdrEvent[] = [];
  for (let i = headerLine + 1; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith("#")) continue;
    let cells = split(raw);
    // Space-delimited rows may contain a multi-word type ("fiber end") when type is the first column.
    if (delimiter === "spaces" && typeCol === 0 && cells.length > header.length) {
      const extra = cells.length - header.length;
      cells = [cells.slice(0, extra + 1).join(" "), ...cells.slice(extra + 1)];
    }
    const lineNo = i + 1;
    const rawType = cells[typeCol] ?? "";
    if (!rawType) throw new OtdrParseError("Missing event type.", lineNo);
    const distance = parseNumber(cells[distanceCol]);
    if (distance === null) throw new OtdrParseError(`Distance "${cells[distanceCol] ?? ""}" is not a number.`, lineNo);
    if (distance < 0) throw new OtdrParseError("Distance cannot be negative.", lineNo);
    const distanceM = round3(distance * toMetres);
    const previous = events[events.length - 1];
    if (previous && distanceM < previous.distanceM) {
      throw new OtdrParseError(`Distance ${distanceM} m is less than the previous event (${previous.distanceM} m); events must be in distance order.`, lineNo);
    }
    const lossCell = lossCol >= 0 ? cells[lossCol] : undefined;
    const lossDb = lossCell === undefined || isBlank(lossCell) ? null : parseNumber(lossCell);
    if (lossCell !== undefined && !isBlank(lossCell) && lossDb === null) throw new OtdrParseError(`Loss "${lossCell}" is not a number.`, lineNo);
    const reflectanceCell = reflectanceCol >= 0 ? cells[reflectanceCol] : undefined;
    const reflectanceValue = reflectanceCell === undefined || isBlank(reflectanceCell) ? null : parseNumber(reflectanceCell);
    const reflectanceDb = reflectanceValue === null ? null : reflectanceIsReturnLoss ? -Math.abs(reflectanceValue) : reflectanceValue;

    events.push({ index: events.length, type: normalizeType(rawType), rawType, distanceM, lossDb, reflectanceDb });
    if (events.length > MAX_OTDR_EVENTS) throw new OtdrParseError(`More than ${MAX_OTDR_EVENTS} events; split the trace.`);
  }
  if (!events.length) throw new OtdrParseError("The trace has a header but no events.");

  const end = [...events].reverse().find((event) => event.type === "end");
  if (!end) warnings.push("No end-of-fiber event; a break cannot be detected from where the trace ends.");
  if (lossCol < 0) warnings.push("No loss column; faults can only come from events marked as fault or break.");
  return { format: "TEXT", events, wavelengthNm, fiberEndM: end?.distanceM ?? null, warnings };
}

function normalizeType(raw: string): OtdrEventType {
  const t = raw.trim().toLowerCase();
  if (/^(launch|start|begin|front)/.test(t)) return "launch";
  if (/(^|\s)(end|eof)\b|fiber\s*end|end\s*of\s*fib/.test(t)) return "end";
  if (/break|cut/.test(t)) return "break";
  if (/fault/.test(t)) return "fault";
  if (/splice|fusion|non-?reflective/.test(t)) return "splice";
  if (/conn/.test(t)) return "connector";
  if (/bend/.test(t)) return "bend";
  if (/reflect/.test(t)) return "reflective";
  return "other";
}

/** Header row: any line naming a distance column ("Distance(m)", "Dist km", "Dis. km"). */
const DISTANCE_HEADER = /dist|\bdis(\.|_|\s|\(|$)/i;

/**
 * In space-separated headers a unit written after the name ("Loss dB",
 * "Dis. km", "Slope dB/km") would otherwise become its own column. Join
 * unit-only tokens onto the column name before them.
 */
function mergeUnitTokens(tokens: string[], spaces: boolean): string[] {
  if (!spaces) return tokens;
  const merged: string[] = [];
  for (const token of tokens) {
    if (merged.length && /^[([]?(km|m|db|db\/km|ns|nm|%)[)\]]?$/i.test(token)) merged[merged.length - 1] += `_${token}`;
    else merged.push(token);
  }
  return merged;
}

function isBlank(cell: string) {
  return /^(|-+|—+|n\/?a)$/i.test(cell.trim());
}

function parseNumber(cell: string | undefined): number | null {
  if (cell === undefined) return null;
  const value = Number(cell.trim());
  return cell.trim() !== "" && Number.isFinite(value) ? value : null;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;
