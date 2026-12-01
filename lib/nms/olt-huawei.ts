/**
 * Huawei OLT (MA5600T / MA5800 "SmartAX", HUAWEI-XPON-MIB) — what the ONT tables
 * mean. Built from a real walk of a SmartAX OLT with 80 PON ports and 3,307 ONTs
 * (2026-11-24, docs/p7-nms.md §26). Rows are indexed <PON ifIndex>.<ONT id>.
 *
 *   config  …2.43.1: 3 serial number (8 bytes: 4-letter vendor + 4 bytes), 9 description
 *   control …2.46.1: 15 run status (1 online, 2 offline), 24 last down cause
 *   optics  …2.51.1: 1 temperature °C, 3 transmitted light, 4 received light
 *                    (0.01 dBm; 2147483647 = no reading, e.g. ONT offline)
 */

export const HUAWEI_ENTERPRISE = "1.3.6.1.4.1.2011";
const GPON = "1.3.6.1.4.1.2011.6.128.1.1.2";
export const HUAWEI_ONT = {
  serial: `${GPON}.43.1.3`,
  description: `${GPON}.43.1.9`,
  runStatus: `${GPON}.46.1.15`,
  lastDownCause: `${GPON}.46.1.24`,
  temperature: `${GPON}.51.1.1`,
  txPower: `${GPON}.51.1.3`,
  rxPower: `${GPON}.51.1.4`,
} as const;

const NO_VALUE = 2147483647;

export const isHuaweiOlt = (d: { kind: string; vendor: string | null; sysObjectId: string | null }) =>
  d.kind === "OLT" && (/huawei/i.test(d.vendor ?? "") || (d.sysObjectId ?? "").replace(/^\./, "").startsWith(HUAWEI_ENTERPRISE));

/** "<pon>.<ont>" after the column OID (ZTE's light table adds a trailing ".1", which is dropped). */
export function ontIndex(oid: string, column: string) {
  const rest = oid.replace(/^\./, "").slice(column.length + 1).split(".");
  if (rest.length === 3 && rest[2] === "1") rest.pop();
  if (rest.length !== 2) return null;
  const pon = Number(rest[0]); const ont = Number(rest[1]);
  return Number.isFinite(pon) && Number.isInteger(ont) ? { pon, ont, key: `${pon}.${ont}` } : null;
}

/** GPON serial: 4 vendor letters + 8 hex digits, e.g. HWTC9D52A4A4 (as shown on the ONT label and in the OLT CLI). */
export function ontSerial(value: unknown) {
  if (!Buffer.isBuffer(value) || value.length < 8) return typeof value === "string" ? value.trim().toUpperCase() || null : null;
  const vendor = value.subarray(0, 4);
  const letters = [...vendor].every((b) => b >= 0x20 && b < 0x7f);
  const hex = (b: Buffer) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
  return letters ? `${vendor.toString("latin1")}${hex(value.subarray(4, 8))}` : hex(value.subarray(0, 8));
}

/** A serial typed by a person, in either form (HWTC9D52A4A4 or 485754439D52A4A4), as the label form. */
export function normalizeSerial(raw: string | null | undefined) {
  const s = (raw ?? "").replace(/[\s:-]/g, "").toUpperCase();
  if (/^[0-9A-F]{16}$/.test(s)) {
    const vendor = Buffer.from(s.slice(0, 8), "hex");
    if ([...vendor].every((b) => b >= 0x41 && b <= 0x5a)) return `${vendor.toString("latin1")}${s.slice(8)}`;
  }
  return s || null;
}

export function runStatus(value: unknown): "ONLINE" | "OFFLINE" | "UNKNOWN" {
  return value === 1 ? "ONLINE" : value === 2 ? "OFFLINE" : "UNKNOWN";
}

/**
 * Why the ONT last went down. 13 dying gasp (lost power) and 2 LOSi (lost its
 * signal: fibre) were by far the most common in the walk; 1 LOS also means signal.
 * Other codes (frame loss, deactivated, reset, …) are kept as OTHER with the code.
 */
export function downCause(value: unknown): "LOS" | "DYING_GASP" | "OTHER" | null {
  if (typeof value !== "number" || value < 0) return null;
  if (value === 13) return "DYING_GASP";
  if (value === 1 || value === 2) return "LOS";
  return "OTHER";
}

/** Light in dBm from 0.01 dBm; null when there is no reading or it is not plausible for GPON. */
export function lightDbm(value: unknown, kind: "rx" | "tx") {
  if (typeof value !== "number" || value === NO_VALUE) return null;
  const dbm = value / 100;
  return kind === "rx" ? (dbm < -50 || dbm > 3 ? null : dbm) : (dbm < -10 || dbm > 10 ? null : dbm);
}

export function temperatureC(value: unknown) {
  return typeof value === "number" && value !== NO_VALUE && value > -40 && value < 120 ? value : null;
}

/** Received light: GPON class B+ ONTs work down to about -27/-28 dBm. */
export function lightLevel(rx: number | null): "GOOD" | "MARGINAL" | "WEAK" | "CRITICAL" | null {
  if (rx === null) return null;
  if (rx > -25) return "GOOD";
  if (rx > -27) return "MARGINAL";
  if (rx > -28) return "WEAK";
  return "CRITICAL";
}
