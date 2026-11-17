/**
 * MikroTik RouterOS health and SFP optics (MIKROTIK-MIB, enterprise 14988).
 * Pure; built from a real CCR2004-16G-2S+ walk on RouterOS 7.25.1 (docs/p7-nms.md §14):
 *
 *   gauge table   .1.3.6.1.4.1.14988.1.1.3.100.1.{2 name, 3 value, 4 unit}.<idx>
 *                 "cpu-temperature" = 44, unit 1 (°C) — matches the older
 *                 processor temperature value .14988.1.1.3.11.0 = 440 (tenths of °C).
 *   optical table .1.3.6.1.4.1.14988.1.1.19.1.1.<col>.<idx>
 *                 2 name ("sfp-sfpplus1-OLT"), 3 rx loss (1 = no light), 4 tx fault,
 *                 5 wavelength (131000 = 1310.00 nm), 6 temperature °C (39),
 *                 7 supply voltage mV (3269), 8 tx bias mA (17),
 *                 9 tx power (-6127 = -6.127 dBm), 10 rx power (-6038 = -6.038 dBm;
 *                 0 when there is no light), 11 vendor ("HG GENUINE"),
 *                 12 serial, 14 part number ("MXPD-243S").
 *
 * Gauge units other than °C (rpm, decivolts, deciamps, deciwatts, status) follow
 * the MIB but were not in this walk: they are shown, but no alarm uses them until
 * a walk from a router with fans and power supplies (CCR2116) confirms them.
 */

export const MIKROTIK = {
  enterprise: "1.3.6.1.4.1.14988",
  gaugeTable: "1.3.6.1.4.1.14988.1.1.3.100",
  opticalTable: "1.3.6.1.4.1.14988.1.1.19.1",
} as const;

export const isMikrotik = (sysObjectId: string | null | undefined) => !!sysObjectId && (sysObjectId === MIKROTIK.enterprise || sysObjectId.startsWith(`${MIKROTIK.enterprise}.`));

export type SensorUnit = "C" | "rpm" | "V" | "A" | "W" | "status" | "unknown";
export type Sensor = { name: string; value: number; unit: SensorUnit; verified: boolean };

/** Unit code → unit, scale, and whether a real walk has confirmed it. */
const UNITS: Record<number, { unit: SensorUnit; scale: number; verified: boolean }> = {
  1: { unit: "C", scale: 1, verified: true },
  2: { unit: "rpm", scale: 1, verified: false },
  3: { unit: "V", scale: 0.1, verified: false },
  4: { unit: "A", scale: 0.1, verified: false },
  5: { unit: "W", scale: 0.1, verified: false },
  6: { unit: "status", scale: 1, verified: false },
};

type Cell = string | number | null;

export function parseGauges(rows: Map<number, Map<number, Cell>>): Sensor[] {
  const out: Sensor[] = [];
  for (const row of rows.values()) {
    const name = typeof row.get(2) === "string" ? (row.get(2) as string).trim() : null;
    const raw = row.get(3);
    const code = row.get(4);
    if (!name || typeof raw !== "number") continue;
    const unit = typeof code === "number" ? UNITS[code] : undefined;
    out.push({ name, value: Math.round(raw * (unit?.scale ?? 1) * 100) / 100, unit: unit?.unit ?? "unknown", verified: unit?.verified ?? false });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Hottest confirmed temperature sensor, for the device alarm and graph. */
export function hottest(sensors: Sensor[] | null | undefined) {
  const temps = (sensors ?? []).filter((s) => s.unit === "C" && s.verified);
  if (!temps.length) return null;
  return temps.reduce((a, b) => (b.value > a.value ? b : a));
}

export type Optics = {
  index: number; name: string;
  rxLoss: boolean; txFault: boolean;
  /** dBm; null when the module reports loss of signal (it then says 0, which is not a reading). */
  rxDbm: number | null; txDbm: number | null;
  temperatureC: number | null; voltageV: number | null; biasMa: number | null; wavelengthNm: number | null;
  vendor: string | null; part: string | null; serial: string | null;
};

const num = (v: Cell | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: Cell | undefined) => (typeof v === "string" && v.trim() ? v.trim() : null);
const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

export function parseOptics(rows: Map<number, Map<number, Cell>>): Optics[] {
  const out: Optics[] = [];
  for (const [index, row] of rows) {
    const name = str(row.get(2));
    if (!name) continue;
    const rxLoss = num(row.get(3)) === 1;
    const rx = num(row.get(10));
    const tx = num(row.get(9));
    const wavelength = num(row.get(5));
    const voltage = num(row.get(7));
    out.push({
      index, name, rxLoss, txFault: num(row.get(4)) === 1,
      rxDbm: rxLoss || rx === null ? null : round(rx / 1000, 2),
      txDbm: tx === null ? null : round(tx / 1000, 2),
      temperatureC: num(row.get(6)),
      voltageV: voltage === null ? null : round(voltage / 1000, 2),
      biasMa: num(row.get(8)),
      wavelengthNm: wavelength ? round(wavelength / 100, 1) : null,
      vendor: str(row.get(11)), part: str(row.get(14)), serial: str(row.get(12)),
    });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Optics belong to the port with the same name (RouterOS ifName); otherwise the same index. */
export function matchOptics<T extends { ifIndex: number; name: string }>(interfaces: T[], optics: Optics[]) {
  const byName = new Map(interfaces.map((i) => [i.name, i]));
  const byIndex = new Map(interfaces.map((i) => [i.ifIndex, i]));
  const matched = new Map<number, Optics>();
  for (const o of optics) {
    const port = byName.get(o.name) ?? byIndex.get(o.index);
    if (port && !matched.has(port.ifIndex)) matched.set(port.ifIndex, o);
  }
  return matched;
}
