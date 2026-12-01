import { ontSerial } from "@/lib/nms/olt-huawei";

/**
 * ZTE OLT (ZXA10 C300 / C320 / C600, ZXGPON-SERVICE-MIB) — what the ONU tables mean (2026-12-01).
 * UNVERIFIED: written from ZTE's published MIB, not from a walk of a real ZTE OLT (IFB runs VSOL).
 * Before relying on it, walk one ZTE OLT (docs/p7-nms.md §30) and compare.
 *
 * Rows are indexed <PON ifIndex>.<ONU id>: the PON part is the gpon-olt port's own IF-MIB ifIndex
 * (e.g. 268501248 for gpon-olt_1/2/1), as on Huawei. The light table adds a trailing ".1".
 *
 *   device …1012.3.28.1.1:   1 ONU type ("ZTE-F660"), 2 name, 3 description, 5 serial
 *                            (8 bytes: 4-letter vendor + 4 bytes; some firmware sends text "1,ZTEGC0A1B2C3")
 *   state  …1012.3.28.2.1:   4 phase state: 1 logging, 2 LOS, 3 syncMib, 4 working, 5 dyingGasp,
 *                            6 authFailed, 7 offline. Online is "working"; the state of an offline ONU
 *                            is also why it went down, so there is no separate down-cause column.
 *   optics …1012.3.50.12.1.1: 10 ONU received light, 14 ONU transmitted light, index <pon>.<onu>.1:
 *                            signed 16-bit, dBm = value × 0.002 − 30 (65535 = no reading).
 * No ONU temperature table is read (none is documented for these boards).
 */

export const ZTE_ENTERPRISE = "1.3.6.1.4.1.3902";
const DEV = "1.3.6.1.4.1.3902.1012.3.28.1.1";
const OPT = "1.3.6.1.4.1.3902.1012.3.50.12.1.1";
export const ZTE_ONT = {
  type: `${DEV}.1`,
  name: `${DEV}.2`,
  description: `${DEV}.3`,
  serial: `${DEV}.5`,
  phaseState: "1.3.6.1.4.1.3902.1012.3.28.2.1.4",
  rxPower: `${OPT}.10`,
  txPower: `${OPT}.14`,
} as const;

export const isZteOlt = (d: { kind: string; vendor: string | null; sysObjectId: string | null }) =>
  d.kind === "OLT" && (/\bzte\b/i.test(d.vendor ?? "") || (d.sysObjectId ?? "").replace(/^\./, "").startsWith(`${ZTE_ENTERPRISE}.`));

const text = (v: unknown) => (Buffer.isBuffer(v) ? v.toString("latin1").replace(/\0+$/, "").trim() : typeof v === "string" ? v.trim() : "");

/** working → online; los, dyingGasp, authFailed, offline and the start-up states → offline. */
export function zteStatus(v: unknown): "ONLINE" | "OFFLINE" | "UNKNOWN" {
  if (v === 4) return "ONLINE";
  return typeof v === "number" && v >= 1 && v <= 7 ? "OFFLINE" : "UNKNOWN";
}

/** Why an offline ONU is down, from the same phase state: LOS = fibre, dyingGasp = lost power. */
export function zteDownCause(v: unknown): "LOS" | "DYING_GASP" | "OTHER" | null {
  if (v === 2) return "LOS";
  if (v === 5) return "DYING_GASP";
  if (v === 6 || v === 7) return "OTHER";
  return null;
}

/** 8 bytes as on the label (ZTEGC0A1B2C3), or the text form some firmware sends ("1,ZTEGC0A1B2C3"). */
export function zteSerial(v: unknown) {
  if (Buffer.isBuffer(v) && v.length === 8) return ontSerial(v);
  const t = text(v).replace(/^\d+,/, "").replace(/\s+/g, "").toUpperCase();
  return t || null;
}

export const zteText = (v: unknown) => text(v) || null;

/** Light in dBm: signed 16-bit × 0.002 − 30; no reading (65535) or implausible for GPON → null. */
export function zteLight(v: unknown, kind: "rx" | "tx") {
  if (typeof v !== "number" || v === 65535) return null;
  const raw = v > 32767 ? v - 65536 : v;
  const dbm = Math.round((raw * 0.002 - 30) * 100) / 100;
  return kind === "rx" ? (dbm < -50 || dbm > 3 ? null : dbm) : (dbm < -10 || dbm > 10 ? null : dbm);
}
