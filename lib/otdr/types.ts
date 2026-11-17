/** Shared OTDR types (P5 slice 3, docs/p5-prediction-models.md §3). */

export const OTDR_EVENT_TYPES = ["launch", "splice", "connector", "reflective", "bend", "fault", "break", "end", "other"] as const;
export type OtdrEventType = (typeof OTDR_EVENT_TYPES)[number];

export type OtdrEvent = {
  /** 0-based position in the trace. */
  index: number;
  type: OtdrEventType;
  /** Event type exactly as written in the file. */
  rawType: string;
  /** Optical distance from the OTDR launch point, metres. */
  distanceM: number;
  /** Event loss in dB (negative = apparent gain); null when not reported. */
  lossDb: number | null;
  reflectanceDb: number | null;
};

export type OtdrTraceFormat = "TEXT" | "SOR";

export type ParsedOtdrTrace = {
  format: OtdrTraceFormat;
  events: OtdrEvent[];
  wavelengthNm: number | null;
  /** Distance of the end-of-fiber event, when the trace reports one. */
  fiberEndM: number | null;
  warnings: string[];
};

export class OtdrParseError extends Error {
  constructor(message: string, readonly line?: number) {
    super(line ? `Line ${line}: ${message}` : message);
    this.name = "OtdrParseError";
  }
}

export const MAX_OTDR_EVENTS = 5000;
export const MAX_OTDR_FILE_BYTES = 2 * 1024 * 1024;
