import { Prisma } from "@prisma/client";
import { walkSubtree, type Session } from "@/lib/nms/snmp-walk";
import { needsAttentionWhere } from "@/lib/nms/onu-discovery";
import { prisma } from "@/lib/prisma";

/**
 * OLT dashboard (docs/p13-operations-platform-plan.md T4): every OLT at once — ONT totals, PON
 * port use, weak light, offline ONUs, hardware (ENTITY-MIB) and history. Reads only.
 *
 * History: after each complete ONT status read, the OLT's counts go into the ordinary graph
 * samples (NmsSample, device metrics ontOnline / ontOffline / ontLos / ontPowerOff / ontWeak, and
 * per PON port ponOnline / ponOffline on the port's NmsInterface), so they are summarised per
 * hour and per day like every other graph (lib/nms/rollups.ts) and kept as long.
 */

export const WEAK_DBM = -27;
export const CRITICAL_DBM = -28;

/** ONTs a PON port can carry: 64 on EPON, 128 on GPON (the usual limit on Huawei, VSOL and ZTE boards). */
export function ponCapacity(name: string) {
  return /epon/i.test(name) && !/gpon/i.test(name) ? 64 : 128;
}

export const OLT_DEVICE_METRICS = ["ontOnline", "ontOffline", "ontLos", "ontPowerOff", "ontWeak"] as const;
export const OLT_PORT_METRICS = ["ponOnline", "ponOffline"] as const;

type Device = { id: string; organizationId: string };

/** The OLT's counts as graph samples; called after a complete status read. Returns how many were written. */
export async function recordOltCounts(d: Device, now = new Date()) {
  const [counts] = await prisma.$queryRaw<Array<Record<string, bigint>>>`
    SELECT count(*) FILTER (WHERE status = 'ONLINE') AS online, count(*) FILTER (WHERE status = 'OFFLINE') AS offline,
      count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'LOS') AS los,
      count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'DYING_GASP') AS power,
      count(*) FILTER (WHERE status = 'ONLINE' AND "rxDbm" <= ${WEAK_DBM}) AS weak
    FROM "NmsOnt" WHERE "deviceId" = ${d.id}::uuid AND status <> 'REMOVED'`;
  const pons = await prisma.$queryRaw<Array<{ interfaceId: string; online: bigint; offline: bigint }>>`
    SELECT i.id AS "interfaceId", count(*) FILTER (WHERE o.status = 'ONLINE') AS online, count(*) FILTER (WHERE o.status = 'OFFLINE') AS offline
    FROM "NmsOnt" o JOIN "NmsInterface" i ON i."deviceId" = o."deviceId" AND i."ifIndex" = o."ponIfIndex"
    WHERE o."deviceId" = ${d.id}::uuid AND o.status <> 'REMOVED' GROUP BY i.id`;
  const base = { organizationId: d.organizationId, deviceId: d.id, at: now };
  const rows: Prisma.NmsSampleCreateManyInput[] = [
    { ...base, metric: "ontOnline", value: Number(counts?.online ?? 0) },
    { ...base, metric: "ontOffline", value: Number(counts?.offline ?? 0) },
    { ...base, metric: "ontLos", value: Number(counts?.los ?? 0) },
    { ...base, metric: "ontPowerOff", value: Number(counts?.power ?? 0) },
    { ...base, metric: "ontWeak", value: Number(counts?.weak ?? 0) },
    ...pons.flatMap((p) => [
      { ...base, interfaceId: p.interfaceId, metric: "ponOnline", value: Number(p.online) },
      { ...base, interfaceId: p.interfaceId, metric: "ponOffline", value: Number(p.offline) },
    ]),
  ];
  await prisma.nmsSample.createMany({ data: rows });
  return rows.length;
}

/* ---------- Hardware: ENTITY-MIB (RFC 6933) and ENTITY-SENSOR-MIB (RFC 3433) ---------- */

const ENT = "1.3.6.1.2.1.47.1.1.1.1";
export const ENTITY_COLUMNS = { descr: 2, containedIn: 4, class: 5, name: 7, hardware: 8, firmware: 9, software: 10, serial: 11, model: 13 } as const;
const SENSOR = "1.3.6.1.2.1.99.1.1.1";
export const SENSOR_COLUMNS = { type: 1, scale: 2, precision: 3, value: 4, status: 5 } as const;

/** entPhysicalClass values worth listing; ports (10) are only counted, containers / slots (5) skipped. */
export const ENTITY_CLASS: Record<number, string> = { 3: "Chassis", 4: "Backplane", 6: "Power supply", 7: "Fan", 8: "Sensor", 9: "Board", 11: "Stack", 12: "CPU" };

export type HardwareItem = { index: number; kind: string; name: string; model: string | null; description: string | null; serial: string | null; hardware: string | null; firmware: string | null; software: string | null; parent: number | null };
export type Temperature = { index: number; name: string; value: number };
export type Hardware = { at: string; supported: boolean; complete: boolean; items: HardwareItem[]; ports: number; temperatures: Temperature[] };

type Cell = unknown;
const str = (v: Cell) => {
  const t = Buffer.isBuffer(v) ? v.toString("utf8").replace(/\0+/g, "").trim() : typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
  // Binary junk (some boards answer raw bytes) is not shown.
  return t && /^[\x20-\x7e -￿]+$/.test(t) ? t.slice(0, 200) : null;
};
const num = (v: Cell) => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : Buffer.isBuffer(v) ? Number(v.toString()) : Number(v));

/** Rows of a table walk, by index then column: { 26516100: { 2: <descr>, 5: 9, … } }. */
export type Rows = Map<number, Map<number, Cell>>;

/** The parts worth listing (chassis, boards, power, fans, CPUs), with model, serial and versions. */
export function parseEntities(rows: Rows): { items: HardwareItem[]; ports: number } {
  const items: HardwareItem[] = [];
  let ports = 0;
  for (const [index, cols] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    const cls = num(cols.get(ENTITY_COLUMNS.class));
    if (cls === 10) { ports++; continue; }
    const kind = ENTITY_CLASS[cls];
    if (!kind) continue;
    const name = str(cols.get(ENTITY_COLUMNS.name)); const description = str(cols.get(ENTITY_COLUMNS.descr));
    const model = str(cols.get(ENTITY_COLUMNS.model)); const serial = str(cols.get(ENTITY_COLUMNS.serial));
    // An empty part (an unnamed sensor, a "board" with nothing set) tells nobody anything.
    if (!name && !description && !model && !serial) continue;
    const parent = num(cols.get(ENTITY_COLUMNS.containedIn));
    items.push({ index, kind, name: name ?? description ?? `${kind} ${index}`, model, description, serial,
      hardware: str(cols.get(ENTITY_COLUMNS.hardware)), firmware: str(cols.get(ENTITY_COLUMNS.firmware)), software: str(cols.get(ENTITY_COLUMNS.software)), parent: Number.isFinite(parent) && parent > 0 ? parent : null });
    if (items.length >= 300) break;
  }
  return { items, ports };
}

/**
 * Temperatures from ENTITY-SENSOR-MIB: sensors of type celsius (8) that are working (status 1),
 * value × 1000^(scale − 9) ÷ 10^precision. Implausible values are dropped.
 */
export function parseTemperatures(sensors: Rows, entities: Rows): Temperature[] {
  const out: Temperature[] = [];
  for (const [index, cols] of sensors) {
    if (num(cols.get(SENSOR_COLUMNS.type)) !== 8) continue;
    const status = cols.has(SENSOR_COLUMNS.status) ? num(cols.get(SENSOR_COLUMNS.status)) : 1;
    if (status !== 1) continue;
    const raw = num(cols.get(SENSOR_COLUMNS.value));
    const scale = cols.has(SENSOR_COLUMNS.scale) ? num(cols.get(SENSOR_COLUMNS.scale)) : 9;
    const precision = cols.has(SENSOR_COLUMNS.precision) ? num(cols.get(SENSOR_COLUMNS.precision)) : 0;
    if (![raw, scale, precision].every(Number.isFinite)) continue;
    const value = Math.round((raw * Math.pow(1000, scale - 9)) / Math.pow(10, Math.max(0, precision)) * 10) / 10;
    if (value < -40 || value > 150) continue;
    const e = entities.get(index);
    out.push({ index, name: str(e?.get(ENTITY_COLUMNS.name)) ?? str(e?.get(ENTITY_COLUMNS.descr)) ?? `Sensor ${index}`, value });
  }
  return out.sort((a, b) => b.value - a.value);
}

export const hottest = (h: Pick<Hardware, "temperatures"> | null | undefined) => (h?.temperatures?.length ? Math.max(...h.temperatures.map((t) => t.value)) : null);

async function walkTable(s: Session, root: string, columns: number[]) {
  const rows: Rows = new Map();
  let complete = true; let error: string | null = null;
  for (const c of columns) {
    const prefix = `${root}.${c}.`;
    const r = await walkSubtree(s, `${root}.${c}`, (vb) => {
      const index = Number(vb.oid.slice(prefix.length));
      if (!Number.isFinite(index)) return;
      const row = rows.get(index) ?? new Map<number, Cell>();
      row.set(c, vb.value); rows.set(index, row);
    }, { maxRows: 5000 });
    if (!r.complete) { complete = false; error = r.error; break; }
    // A table the device does not have answers nothing in its first column: stop there.
    if (c === columns[0] && r.rows === 0) break;
  }
  return { rows, complete, error };
}

/** Read the OLT's parts and temperatures, store them on the device, and add a temperature sample. */
export async function readOltHardware(d: Device, s: Session, now = new Date()) {
  const ent = await walkTable(s, ENT, [ENTITY_COLUMNS.class, ENTITY_COLUMNS.descr, ENTITY_COLUMNS.containedIn, ENTITY_COLUMNS.name, ENTITY_COLUMNS.hardware, ENTITY_COLUMNS.firmware, ENTITY_COLUMNS.software, ENTITY_COLUMNS.serial, ENTITY_COLUMNS.model]);
  const sen = ent.complete ? await walkTable(s, SENSOR, [SENSOR_COLUMNS.type, SENSOR_COLUMNS.scale, SENSOR_COLUMNS.precision, SENSOR_COLUMNS.value, SENSOR_COLUMNS.status]) : { rows: new Map() as Rows, complete: false, error: ent.error };
  const { items, ports } = parseEntities(ent.rows);
  const temperatures = parseTemperatures(sen.rows, ent.rows);
  const complete = ent.complete && sen.complete;
  // A failed read keeps what was read before, rather than showing an empty OLT.
  if (!complete && !items.length) return { rows: 0, complete, error: ent.error ?? sen.error };
  const hardware: Hardware = { at: now.toISOString(), supported: ent.rows.size > 0 || sen.rows.size > 0, complete, items, ports, temperatures };
  await prisma.nmsDevice.update({ where: { id: d.id }, data: { hardware: hardware as unknown as Prisma.InputJsonValue, hardwareAt: now } });
  const hot = hottest(hardware);
  if (hot !== null) await prisma.nmsSample.create({ data: { organizationId: d.organizationId, deviceId: d.id, metric: "temperatureC", value: hot, at: now } });
  return { rows: ent.rows.size + sen.rows.size, complete, error: ent.error ?? sen.error };
}

/* ---------- The fleet view ---------- */

const n = (v: bigint | number | null | undefined) => Number(v ?? 0);

/**
 * Everything the OLT dashboard shows, for one organization. Customer names only when
 * `showCustomers` (the same roles as the ONT list).
 */
export async function oltFleet(organizationId: string, showCustomers: boolean) {
  const olts = await prisma.nmsDevice.findMany({
    where: { organizationId, kind: "OLT" }, orderBy: { name: "asc" },
    select: { id: true, name: true, vendor: true, model: true, managementIp: true, state: true, stateSince: true, enabled: true, uptimeSeconds: true, cpuPct: true, memoryPct: true, sysDescr: true,
      snmpCredentials: true, hardware: true, hardwareAt: true, siteAsset: { select: { id: true, code: true, name: true } } },
  });
  const ids = olts.map((o) => o.id);
  if (!ids.length) return { olts: [], totals: null, pons: [], weak: [], offline: [] };
  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  const [perOlt, perPon, weak, offline, names, reads, waiting] = await Promise.all([
    prisma.$queryRaw<Array<Record<string, bigint> & { deviceId: string }>>`
      SELECT "deviceId", count(*) AS total, count(*) FILTER (WHERE status = 'ONLINE') AS online, count(*) FILTER (WHERE status = 'OFFLINE') AS offline,
        count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'LOS') AS los, count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'DYING_GASP') AS "dyingGasp",
        count(*) FILTER (WHERE status = 'ONLINE' AND "rxDbm" <= ${WEAK_DBM}) AS weak, count(*) FILTER (WHERE status = 'ONLINE' AND "rxDbm" <= ${CRITICAL_DBM}) AS critical,
        count("customerId") AS matched
      FROM "NmsOnt" WHERE "deviceId" IN (${idList}) AND status <> 'REMOVED' GROUP BY 1`,
    prisma.$queryRaw<Array<{ deviceId: string; pon: number; total: bigint; online: bigint; offline: bigint; los: bigint; power: bigint; weak: bigint; worst: number | null; average: number | null }>>`
      SELECT "deviceId", "ponIfIndex" AS pon, count(*) AS total, count(*) FILTER (WHERE status = 'ONLINE') AS online, count(*) FILTER (WHERE status = 'OFFLINE') AS offline,
        count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'LOS') AS los, count(*) FILTER (WHERE status = 'OFFLINE' AND "lastDownCause" = 'DYING_GASP') AS power,
        count(*) FILTER (WHERE status = 'ONLINE' AND "rxDbm" <= ${WEAK_DBM}) AS weak,
        min("rxDbm") FILTER (WHERE status = 'ONLINE') AS worst, avg("rxDbm") FILTER (WHERE status = 'ONLINE') AS average
      FROM "NmsOnt" WHERE "deviceId" IN (${idList}) AND status <> 'REMOVED' GROUP BY 1, 2`,
    prisma.nmsOnt.findMany({ where: { deviceId: { in: ids }, status: "ONLINE", rxDbm: { lte: WEAK_DBM } }, orderBy: { rxDbm: "asc" }, take: 100,
      select: { id: true, deviceId: true, ponIfIndex: true, ontId: true, serial: true, description: true, rxDbm: true, txDbm: true, lightAt: true, customer: { select: { id: true, accountRef: true, name: true } } } }),
    prisma.nmsOnt.findMany({ where: { deviceId: { in: ids }, status: "OFFLINE" }, orderBy: { statusSince: "desc" }, take: 200,
      select: { id: true, deviceId: true, ponIfIndex: true, ontId: true, serial: true, description: true, statusSince: true, lastDownCause: true, customer: { select: { id: true, accountRef: true, name: true } } } }),
    prisma.nmsInterface.findMany({ where: { deviceId: { in: ids } }, select: { id: true, deviceId: true, ifIndex: true, name: true, alias: true, operStatus: true } }),
    prisma.nmsWorkerState.findMany({ where: { key: { in: ids.flatMap((id) => [`ont.status.${id}`, `ont.light.${id}`, `ont.hardware.${id}`]) } }, select: { key: true, value: true } }),
    prisma.ontDiscovery.groupBy({ by: ["deviceId"], where: needsAttentionWhere(organizationId), _count: { _all: true } }),
  ]);

  const oltName = new Map(olts.map((o) => [o.id, o.name]));
  const port = new Map(names.map((p) => [`${p.deviceId}:${p.ifIndex}`, p]));
  const portName = (deviceId: string, pon: number) => { const p = port.get(`${deviceId}:${pon}`); return p ? p.name || p.alias || `PON ${pon}` : `PON ${pon}`; };
  const read = (key: string) => reads.find((r) => r.key === key)?.value ?? null;
  const customer = (c: { id: string; accountRef: string; name: string | null } | null) => (c ? { id: c.id, accountRef: c.accountRef, name: showCustomers ? c.name : null } : null);

  const pons = perPon.map((p) => {
    const name = portName(p.deviceId, p.pon);
    const capacity = ponCapacity(name);
    return { deviceId: p.deviceId, olt: oltName.get(p.deviceId) ?? "", interfaceId: port.get(`${p.deviceId}:${p.pon}`)?.id ?? null, ifIndex: p.pon, name, capacity,
      total: n(p.total), online: n(p.online), offline: n(p.offline), los: n(p.los), powerOff: n(p.power), weak: n(p.weak),
      used: Math.round((n(p.total) / capacity) * 100), worstRx: p.worst, averageRx: p.average === null ? null : Math.round(p.average * 100) / 100 };
  });
  // Needs attention first: lost signal (a fibre cut affects a whole port), then weak light, then the fullest.
  pons.sort((a, b) => b.los - a.los || b.offline - a.offline || b.weak - a.weak || b.used - a.used || a.olt.localeCompare(b.olt) || a.ifIndex - b.ifIndex);

  const list = olts.map((o) => {
    const c = perOlt.find((r) => r.deviceId === o.id);
    const hw = (o.hardware ?? null) as Hardware | null;
    const own = pons.filter((p) => p.deviceId === o.id);
    const chassis = hw?.items.find((i) => i.kind === "Chassis");
    return {
      id: o.id, name: o.name, vendor: o.vendor, model: o.model ?? chassis?.model ?? null, managementIp: o.managementIp, state: o.enabled ? o.state : "PAUSED", stateSince: o.stateSince,
      site: o.siteAsset, uptimeSeconds: o.uptimeSeconds, cpuPct: o.cpuPct, memoryPct: o.memoryPct, snmp: !!o.snmpCredentials,
      counts: { total: n(c?.total), online: n(c?.online), offline: n(c?.offline), los: n(c?.los), dyingGasp: n(c?.dyingGasp), weak: n(c?.weak), critical: n(c?.critical), matched: n(c?.matched) },
      waiting: waiting.find((w) => w.deviceId === o.id)?._count._all ?? 0,
      ponPorts: own.length, ponPortsInUse: own.filter((p) => p.total > 0).length, fullest: own.reduce((m, p) => Math.max(m, p.used), 0),
      temperatureC: hottest(hw), hardware: hw, hardwareAt: o.hardwareAt,
      lastRead: { status: read(`ont.status.${o.id}`), light: read(`ont.light.${o.id}`), hardware: read(`ont.hardware.${o.id}`) },
    };
  });
  const sum = (k: keyof (typeof list)[number]["counts"]) => list.reduce((s, o) => s + o.counts[k], 0);
  const totals = {
    olts: list.length, up: list.filter((o) => o.state === "UP").length, down: list.filter((o) => o.state === "DOWN").length,
    onts: sum("total"), online: sum("online"), offline: sum("offline"), los: sum("los"), dyingGasp: sum("dyingGasp"), weak: sum("weak"), critical: sum("critical"), matched: sum("matched"),
    waiting: list.reduce((s, o) => s + o.waiting, 0), ponPorts: pons.length, nearlyFull: pons.filter((p) => p.used >= 85).length,
  };
  return {
    olts: list, totals, pons,
    weak: weak.map((o) => ({ id: o.id, deviceId: o.deviceId, olt: oltName.get(o.deviceId) ?? "", port: portName(o.deviceId, o.ponIfIndex), ontId: o.ontId, serial: o.serial, description: o.description, rxDbm: o.rxDbm, txDbm: o.txDbm, lightAt: o.lightAt, customer: customer(o.customer) })),
    offline: offline.map((o) => ({ id: o.id, deviceId: o.deviceId, olt: oltName.get(o.deviceId) ?? "", port: portName(o.deviceId, o.ponIfIndex), ontId: o.ontId, serial: o.serial, description: o.description, since: o.statusSince, cause: o.lastDownCause, customer: customer(o.customer) })),
  };
}
