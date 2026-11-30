/**
 * VSOL OLT (V1600G series) — what the ONU tables mean. Built from a real walk of
 * a V1600GS ("TN-OLT", 34 ONUs, 2026-11-24; docs/p7-nms.md §28). Rows are indexed
 * <PON number>.<ONU id>; PON 1 is the port named "GPON0/1" in IF-MIB. VSOL sends
 * most values as text ("Power Off", "-12.15").
 *
 *   …6.1.1.1.1:  4 status (1 online, 2 offline), 7 name ("N/A" when unset),
 *                10 last down reason ("Power Off", "Onu Los")
 *   …6.1.1.2.1:  5 serial (ZTEGda515910), 6 model
 *   …6.1.1.3.1:  3 temperature °C, 6 ONU transmit dBm, 7 ONU receive dBm (text)
 */

export const VSOL_ENTERPRISE = "1.3.6.1.4.1.37950";
const ONU = "1.3.6.1.4.1.37950.1.1.6.1.1";
export const VSOL_ONT = {
  runStatus: `${ONU}.1.1.4`,
  name: `${ONU}.1.1.7`,
  lastDownReason: `${ONU}.1.1.10`,
  serial: `${ONU}.2.1.5`,
  temperature: `${ONU}.3.1.3`,
  txPower: `${ONU}.3.1.6`,
  rxPower: `${ONU}.3.1.7`,
} as const;

export const isVsolOlt = (d: { kind: string; vendor: string | null; sysObjectId: string | null }) =>
  d.kind === "OLT" && (/v-?sol/i.test(d.vendor ?? "") || (d.sysObjectId ?? "").replace(/^\./, "").startsWith(VSOL_ENTERPRISE));

const text = (v: unknown) => (Buffer.isBuffer(v) ? v.toString("latin1").replace(/\0+$/, "").trim() : typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

export function vsolStatus(v: unknown): "ONLINE" | "OFFLINE" | "UNKNOWN" {
  return v === 1 ? "ONLINE" : v === 2 ? "OFFLINE" : "UNKNOWN";
}

/** "Power Off" = dying gasp; "Onu Los" / "LOS…" = lost signal (fibre); "N/A" = none. */
export function vsolDownCause(v: unknown): "LOS" | "DYING_GASP" | "OTHER" | null {
  const t = text(v).toLowerCase();
  if (!t || t === "n/a" || t === "none") return null;
  if (t.includes("power")) return "DYING_GASP";
  if (/\blos\b|loss of signal|lof/.test(t)) return "LOS";
  return "OTHER";
}

/** "-12.15" (dBm) → -12.15; empty, "N/A", implausible, or exactly 0 → null (offline ONUs report "0.00" for light and temperature). */
export function vsolNumber(v: unknown, min: number, max: number) {
  const t = text(v);
  if (!t || /n\/a/i.test(t)) return null;
  const n = Number.parseFloat(t);
  return Number.isFinite(n) && n >= min && n <= max && n !== 0 ? n : null;
}

export const vsolSerial = (v: unknown) => text(v).toUpperCase() || null;
export const vsolName = (v: unknown) => { const t = text(v); return t && !/^n\/a$/i.test(t) ? t : null; };

/** The IF-MIB ifIndex of PON n: the interface named GPON0/n (or EPON0/n), else n itself. */
export function vsolPonIfIndex(pon: number, interfaces: Array<{ ifIndex: number; name: string }>) {
  const port = interfaces.find((i) => new RegExp(`^[GE]PON0/${pon}$`, "i").test(i.name));
  return port ? port.ifIndex : pon;
}

/**
 * The auto-find list (MIB V1600G, gOnuAutoFind, …6.1.2): ONUs plugged in but not registered.
 * Rows <PON>.<n>, only while such ONUs are present (empty in the walk of 2026-11-24).
 *   base   …6.1.2.1.1: 3 serial, 4 state (the OLT's own value; kept as reported)
 *   detail …6.1.2.2.1: 5 LOID, 7 model, 8 firmware version
 */
const FIND = "1.3.6.1.4.1.37950.1.1.6.1.2";
export const VSOL_AUTOFIND = {
  baseSerial: `${FIND}.1.1.3`,
  baseState: `${FIND}.1.1.4`,
  detailLoid: `${FIND}.2.1.5`,
  detailModel: `${FIND}.2.1.7`,
  detailVersion: `${FIND}.2.1.8`,
} as const;
/** The model each registered ONU reports (…6.1.1.2.1.6: "F670LV9.0"; "unknown" when it does not say). */
export const VSOL_ONT_MODEL = `${ONU}.2.1.6`;
