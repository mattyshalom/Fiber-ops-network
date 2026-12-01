import { decryptCredentials } from "@/lib/nms/credentials";
import { syncOntAlarms } from "@/lib/nms/ont-alarms";
import { downCause, HUAWEI_ONT, isHuaweiOlt, lightDbm, normalizeSerial, ontIndex, ontSerial, runStatus, temperatureC } from "@/lib/nms/olt-huawei";
import { isVsolOlt, VSOL_ONT, VSOL_ONT_MODEL, vsolDownCause, vsolName, vsolNumber, vsolPonIfIndex, vsolSerial, vsolStatus } from "@/lib/nms/olt-vsol";
import { isZteOlt, ZTE_ONT, zteDownCause, zteLight, zteSerial, zteStatus, zteText } from "@/lib/nms/olt-zte";
import { lifecycleChanges, modelText, noteNewOnts, readAutofind, saveAutofind, syncDiscoveryAlarm, vendorFromSerial, type Placed } from "@/lib/nms/onu-discovery";
import { openSession } from "@/lib/nms/snmp";
import { walkSubtree, type Session } from "@/lib/nms/snmp-walk";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { accountNumber } from "@/lib/nms/ont-match";
import { readOltHardware, recordOltCounts } from "@/lib/nms/olt-dashboard";
import { onuNameDescriptions } from "@/lib/nms/ont-match-data";

/**
 * ONTs on OLTs (docs/p7-nms.md §26, §28). OLTs answer big tables slowly (a 3,300-ONT
 * Huawei took about 15 s per column), so ONT data is read on its own schedule,
 * one column at a time (light on Huawei one PON port at a time):
 *   status (online/offline, why it went down)   every NMS_ONT_STATUS_MINUTES (5)
 *   light (received/transmitted, temperature)   every NMS_ONT_LIGHT_MINUTES (30)
 *   serials and descriptions (+ customer match) every NMS_ONT_CONFIG_HOURS (6), and on the first run
 * Each task is claimed in NmsWorkerState first, so two pollers never read the same OLT at once.
 * What the vendor tables mean is in a profile per make (Huawei, VSOL, ZTE).
 */

const STATUS_MS = Math.max(1, Number(process.env.NMS_ONT_STATUS_MINUTES) || 5) * 60_000;
const LIGHT_MS = Math.max(5, Number(process.env.NMS_ONT_LIGHT_MINUTES) || 30) * 60_000;
const CONFIG_MS = Math.max(1, Number(process.env.NMS_ONT_CONFIG_HOURS) || 6) * 3_600_000;
/** OLT parts and temperatures (T4): a small table, read every 15 minutes. */
const HARDWARE_MS = 15 * 60_000;
/**
 * A small OLT (up to SMALL_OLT ONTs) answers a full read in a second or two, so it is read far
 * more often: status every minute, light every 10 minutes, serials and descriptions every 15
 * minutes. Large OLTs keep the defaults above (each read walks thousands of rows). Explicit
 * NMS_ONT_* settings always win.
 */
const SMALL_OLT = 512;
export function ontIntervals(onts: number) {
  const small = onts <= SMALL_OLT;
  return {
    status: process.env.NMS_ONT_STATUS_MINUTES || !small ? STATUS_MS : 60_000,
    light: process.env.NMS_ONT_LIGHT_MINUTES || !small ? LIGHT_MS : 10 * 60_000,
    config: process.env.NMS_ONT_CONFIG_HOURS || !small ? CONFIG_MS : 15 * 60_000,
  };
}

/** "Refresh now": make every ONT read for this OLT due, so the poller runs them within seconds. */
export async function refreshOntsNow(deviceId: string) {
  await prisma.nmsWorkerState.updateMany({ where: { key: { in: [`ont.status.${deviceId}`, `ont.config.${deviceId}`, `ont.light.${deviceId}`, `ont.discover.${deviceId}`, `ont.hardware.${deviceId}`] } }, data: { value: "2000-01-01T00:00:00.000Z" } });
}

type Device = { id: string; organizationId: string; name: string; managementIp: string; snmpPort: number; snmpCredentials: string };
export type OntTaskResult = { device: string; task: "status" | "light" | "config" | "discover" | "hardware"; rows: number; complete: boolean; error: string | null; wentOffline?: number; cameOnline?: number; matched?: number; alarms?: number; added?: number; left?: number };

/** What one OLT make's ONT tables mean. Rows are indexed <PON>.<ONT>. */
export type OltProfile = {
  vendor: string;
  columns: { status: string; cause: string; serial: string; description: string | null; rx: string; tx: string; temp: string | null; model?: string | null };
  status: (v: unknown) => "ONLINE" | "OFFLINE" | "UNKNOWN";
  cause: (v: unknown) => { cause: string | null; code: number | null };
  serial: (v: unknown) => string | null;
  description: (v: unknown) => string | null;
  rx: (v: unknown) => number | null;
  tx: (v: unknown) => number | null;
  temp: (v: unknown) => number | null;
  /** Light read one PON port at a time (big, slow OLTs) or one column at a time. */
  lightPerPort: boolean;
  /** The index's PON part is already the port's ifIndex (Huawei), or a PON number to map to it (VSOL). */
  ponIsIfIndex: boolean;
  /** The OLT's list of ONUs waiting unregistered can be read (checked on a real OLT of this make; T2). */
  autofind: boolean;
};

const text = (v: unknown) => (Buffer.isBuffer(v) ? v.toString("utf8").replace(/\0+$/, "").trim() || null : typeof v === "string" ? v.trim() || null : null);

export const HUAWEI_PROFILE: OltProfile = {
  vendor: "Huawei",
  columns: { status: HUAWEI_ONT.runStatus, cause: HUAWEI_ONT.lastDownCause, serial: HUAWEI_ONT.serial, description: HUAWEI_ONT.description, rx: HUAWEI_ONT.rxPower, tx: HUAWEI_ONT.txPower, temp: HUAWEI_ONT.temperature },
  status: runStatus,
  cause: (v) => ({ cause: downCause(v), code: typeof v === "number" ? v : null }),
  serial: ontSerial, description: text,
  rx: (v) => lightDbm(v, "rx"), tx: (v) => lightDbm(v, "tx"), temp: temperatureC,
  lightPerPort: true, ponIsIfIndex: true, autofind: false,
};

export const VSOL_PROFILE: OltProfile = {
  vendor: "VSOL",
  columns: { status: VSOL_ONT.runStatus, cause: VSOL_ONT.lastDownReason, serial: VSOL_ONT.serial, description: VSOL_ONT.name, rx: VSOL_ONT.rxPower, tx: VSOL_ONT.txPower, temp: VSOL_ONT.temperature, model: VSOL_ONT_MODEL },
  status: vsolStatus,
  cause: (v) => ({ cause: vsolDownCause(v), code: null }),
  serial: vsolSerial, description: vsolName,
  rx: (v) => vsolNumber(v, -50, 3), tx: (v) => vsolNumber(v, -10, 10), temp: (v) => vsolNumber(v, -40, 120),
  lightPerPort: false, ponIsIfIndex: false, autofind: true,
};

/**
 * ZTE C300 / C320 / C600 (2026-12-01, UNVERIFIED: from ZTE's MIB, not yet a real walk; olt-zte.ts).
 * The phase state is both the status and, when offline, the reason; the ONU's name is what
 * FiberOps' rename sets, so it is read as the description. No temperature.
 */
export const ZTE_PROFILE: OltProfile = {
  vendor: "ZTE",
  columns: { status: ZTE_ONT.phaseState, cause: ZTE_ONT.phaseState, serial: ZTE_ONT.serial, description: ZTE_ONT.name, rx: ZTE_ONT.rxPower, tx: ZTE_ONT.txPower, temp: null, model: ZTE_ONT.type },
  status: zteStatus,
  cause: (v) => ({ cause: zteDownCause(v), code: typeof v === "number" ? v : null }),
  serial: zteSerial, description: zteText,
  rx: (v) => zteLight(v, "rx"), tx: (v) => zteLight(v, "tx"), temp: () => null,
  lightPerPort: true, ponIsIfIndex: true, autofind: false,
};

export function profileFor(d: { kind: string; vendor: string | null; sysObjectId: string | null }) {
  return isHuaweiOlt(d) ? HUAWEI_PROFILE : isVsolOlt(d) ? VSOL_PROFILE : isZteOlt(d) ? ZTE_PROFILE : null;
}

/** Claim a task if it is due: true when this process should run it now. */
async function claim(key: string, everyMs: number, now: Date) {
  const due = new Date(now.getTime() - everyMs).toISOString();
  const n = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${now.toISOString()}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < ${due}`;
  return n > 0;
}

function session(d: Device) {
  return openSession({ address: d.managementIp, port: d.snmpPort, credentials: decryptCredentials(d.snmpCredentials), timeoutMs: 10_000, retries: 1 });
}

/** Turns an index's PON part into the port's ifIndex (VSOL: PON 1 → the ifIndex of "GPON0/1"). */
async function ponMapper(d: Device, p: OltProfile) {
  if (p.ponIsIfIndex) return (pon: number) => pon;
  const ports = await prisma.nmsInterface.findMany({ where: { deviceId: d.id }, select: { ifIndex: true, name: true } });
  return (pon: number) => vsolPonIfIndex(pon, ports);
}

async function readColumn(s: Session, column: string, ponOf: (pon: number) => number, onValue: (key: string, pon: number, ont: number, value: unknown) => void) {
  return walkSubtree(s, column, (vb) => { const i = ontIndex(vb.oid, column); if (i) { const pon = ponOf(i.pon); onValue(`${pon}.${i.ont}`, pon, i.ont, vb.value); } });
}

/** Online / offline and why each ONT last went down. */
export async function readStatus(d: Device, s: Session, p: OltProfile = HUAWEI_PROFILE) {
  const ponOf = await ponMapper(d, p);
  const status = new Map<string, { pon: number; ont: number; status: string; code: number | null; cause: string | null }>();
  const a = await readColumn(s, p.columns.status, ponOf, (key, pon, ont, v) => status.set(key, { pon, ont, status: p.status(v), code: null, cause: null }));
  const b = await readColumn(s, p.columns.cause, ponOf, (key, _p, _o, v) => { const row = status.get(key); if (row) Object.assign(row, p.cause(v)); });
  const before = new Map((await prisma.nmsOnt.findMany({ where: { deviceId: d.id }, select: { ponIfIndex: true, ontId: true, status: true } })).map((o) => [`${o.ponIfIndex}.${o.ontId}`, o.status]));
  let wentOffline = 0; let cameOnline = 0;
  const rows = [...status.values()];
  const changes: Array<{ pon: number; ont: number; kind: "OFFLINE" | "ONLINE" | "REGISTERED" }> = [];
  for (const r of rows) {
    const was = before.get(`${r.pon}.${r.ont}`);
    // A new ONT on an OLT already read before (T2): recorded, and its serial is read at once.
    if (was === undefined && before.size) changes.push({ pon: r.pon, ont: r.ont, kind: "REGISTERED" });
    if (was === "ONLINE" && r.status === "OFFLINE") { wentOffline++; changes.push({ pon: r.pon, ont: r.ont, kind: "OFFLINE" }); }
    if (was === "OFFLINE" && r.status === "ONLINE") { cameOnline++; changes.push({ pon: r.pon, ont: r.ont, kind: "ONLINE" }); }
  }
  // The database's clock, not the app's: seenAt below is stamped with the database's now(), and a
  // database clock behind the app's (Docker on Windows) would mark ONTs just seen as REMOVED.
  const [{ now: started }] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT now() AS now`;
  if (rows.length) {
    await prisma.$executeRaw`
      INSERT INTO "NmsOnt" (id, "organizationId", "deviceId", "ponIfIndex", "ontId", status, "statusSince", "lastDownCode", "lastDownCause", "seenAt", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), ${d.organizationId}::uuid, ${d.id}::uuid, v.pon, v.ont, v.status, now(), v.code, v.cause, now(), now(), now()
      FROM unnest(${rows.map((r) => r.pon)}::float8[], ${rows.map((r) => r.ont)}::int[], ${rows.map((r) => r.status)}::text[], ${rows.map((r) => r.code)}::int[], ${rows.map((r) => r.cause)}::text[]) AS v(pon, ont, status, code, cause)
      ON CONFLICT ("deviceId", "ponIfIndex", "ontId") DO UPDATE SET
        "statusSince" = CASE WHEN "NmsOnt".status IS DISTINCT FROM EXCLUDED.status THEN now() ELSE "NmsOnt"."statusSince" END,
        "lastWentOfflineAt" = CASE WHEN "NmsOnt".status = 'ONLINE' AND EXCLUDED.status = 'OFFLINE' THEN now() ELSE "NmsOnt"."lastWentOfflineAt" END,
        status = EXCLUDED.status, "lastDownCode" = EXCLUDED."lastDownCode", "lastDownCause" = EXCLUDED."lastDownCause", "seenAt" = now(), "updatedAt" = now()`;
  }
  // History of ups and downs (30 days), for matching ONTs to customers by timing (§29).
  if (changes.length) {
    await prisma.$executeRaw`
      INSERT INTO "NmsOntEvent" ("organizationId", "ontId", kind, at)
      SELECT ${d.organizationId}::uuid, o.id, v.kind, now()
      FROM unnest(${changes.map((c) => c.pon)}::float8[], ${changes.map((c) => c.ont)}::int[], ${changes.map((c) => c.kind)}::text[]) AS v(pon, ont, kind)
      JOIN "NmsOnt" o ON o."deviceId" = ${d.id}::uuid AND o."ponIfIndex" = v.pon AND o."ontId" = v.ont`;
  }
  // Ups and downs are kept 30 days; registrations, replacements, moves and removals a year (T2).
  await prisma.$executeRaw`DELETE FROM "NmsOntEvent" e USING "NmsOnt" o WHERE e."ontId" = o.id AND o."deviceId" = ${d.id}::uuid
    AND ((e.kind IN ('OFFLINE', 'ONLINE') AND e.at < now() - interval '30 days') OR e.at < now() - interval '400 days')`;
  if (changes.some((c) => c.kind === "REGISTERED")) await prisma.nmsWorkerState.updateMany({ where: { key: `ont.config.${d.id}` }, data: { value: "2000-01-01T00:00:00.000Z" } });
  // A complete read that no longer lists an ONT: it was removed from the OLT.
  if (a.complete && b.complete) {
    const gone = await prisma.nmsOnt.findMany({ where: { deviceId: d.id, seenAt: { lt: started }, status: { not: "REMOVED" } }, select: { id: true } });
    if (gone.length) await prisma.$transaction([
      prisma.nmsOnt.updateMany({ where: { id: { in: gone.map((g) => g.id) } }, data: { status: "REMOVED", statusSince: new Date() } }),
      prisma.nmsOntEvent.createMany({ data: gone.map((g) => ({ organizationId: d.organizationId, ontId: g.id, kind: "REMOVED" })) }),
    ]);
  }
  // Grouped alarms only from a complete read (a partial one would look like ONTs vanishing).
  const alarms = a.complete && b.complete ? await syncOntAlarms(d) : 0;
  // The OLT's counts for the dashboard's history (T4).
  if (a.complete && b.complete) await recordOltCounts(d);
  return { rows: rows.length, complete: a.complete && b.complete, error: a.error ?? b.error, wentOffline, cameOnline, alarms };
}

/** Received / transmitted light and temperature (Huawei: one PON port at a time, so a slow port only loses its own readings). */
export async function readLight(d: Device, s: Session, p: OltProfile = HUAWEI_PROFILE) {
  const ponOf = await ponMapper(d, p);
  const light = new Map<string, { pon: number; ont: number; rx: number | null; tx: number | null; temp: number | null }>();
  const fields = ([[p.columns.rx, "rx"], [p.columns.tx, "tx"], [p.columns.temp, "temp"]] as const).filter((f): f is [string, "rx" | "tx" | "temp"] => f[0] !== null);
  const take = (column: string, field: "rx" | "tx" | "temp") => (vb: { oid: string; value: unknown }) => {
    const i = ontIndex(vb.oid, column); if (!i) return;
    const pon = ponOf(i.pon); const key = `${pon}.${i.ont}`;
    const row = light.get(key) ?? { pon, ont: i.ont, rx: null, tx: null, temp: null };
    row[field] = p[field](vb.value);
    light.set(key, row);
  };
  let complete = true; let error: string | null = null;
  const subtrees = p.lightPerPort
    ? (await prisma.nmsOnt.findMany({ where: { deviceId: d.id, status: { not: "REMOVED" } }, distinct: ["ponIfIndex"], select: { ponIfIndex: true } })).map((x) => `.${x.ponIfIndex}`)
    : [""];
  for (const sub of subtrees) {
    for (const [column, field] of fields) {
      const r = await walkSubtree(s, `${column}${sub}`, take(column, field), { maxRepetitions: 10 });
      if (!r.complete) { complete = false; error = r.error; break; }
    }
  }
  const rows = [...light.values()];
  if (rows.length) {
    await prisma.$executeRaw`
      UPDATE "NmsOnt" o SET "rxDbm" = v.rx, "txDbm" = v.tx, "temperatureC" = v.temp, "lightAt" = now(), "updatedAt" = now()
      FROM unnest(${rows.map((r) => r.pon)}::float8[], ${rows.map((r) => r.ont)}::int[], ${rows.map((r) => r.rx)}::float8[], ${rows.map((r) => r.tx)}::float8[], ${rows.map((r) => r.temp)}::float8[]) AS v(pon, ont, rx, tx, temp)
      WHERE o."deviceId" = ${d.id}::uuid AND o."ponIfIndex" = v.pon AND o."ontId" = v.ont`;
  }
  return { rows: rows.length, complete, error };
}

/** Serial numbers and descriptions, then match unmatched ONTs to customers. */
export async function readConfig(d: Device, s: Session, p: OltProfile = HUAWEI_PROFILE) {
  const ponOf = await ponMapper(d, p);
  const cfg = new Map<string, { pon: number; ont: number; serial: string | null; description: string | null; model: string | null }>();
  const a = await readColumn(s, p.columns.serial, ponOf, (key, pon, ont, v) => cfg.set(key, { pon, ont, serial: p.serial(v), description: null, model: null }));
  const b = p.columns.description
    ? await readColumn(s, p.columns.description, ponOf, (key, pon, ont, v) => {
      const row = cfg.get(key) ?? { pon, ont, serial: null, description: null, model: null };
      row.description = p.description(v);
      cfg.set(key, row);
    })
    : { complete: true, error: null };
  // The model, where the OLT reports it (VSOL). Missing or failing: kept as it was.
  if (p.columns.model) await readColumn(s, p.columns.model, ponOf, (key, _pon, _ont, v) => { const row = cfg.get(key); if (row) row.model = modelText(v); });
  const rows = [...cfg.values()];

  // History (T2): replacements and moves, worked out against the list as it was.
  const ponNames = new Map((await prisma.nmsInterface.findMany({ where: { deviceId: d.id }, select: { ifIndex: true, name: true } })).map((i) => [i.ifIndex, i.name]));
  const place = (dev: string, pon: number, ont: number) => `${dev} ${ponNames.get(pon) ?? `PON ${pon}`} ONT ${ont}`;
  const beforeRows = await prisma.nmsOnt.findMany({ where: { deviceId: d.id }, select: { id: true, deviceId: true, ponIfIndex: true, ontId: true, serial: true, customerId: true, status: true } });
  const before: Placed[] = beforeRows.filter((b) => b.status !== "REMOVED").map((b) => ({ id: b.id, deviceId: b.deviceId, pon: b.ponIfIndex, ont: b.ontId, serial: b.serial, customerId: b.customerId, place: place(d.name, b.ponIfIndex, b.ontId) }));
  const removedHere = beforeRows.filter((b) => b.status === "REMOVED").map((b) => ({ id: b.id, deviceId: b.deviceId, pon: b.ponIfIndex, ont: b.ontId, serial: b.serial, customerId: b.customerId, place: place(d.name, b.ponIfIndex, b.ontId) }));
  const serials = rows.flatMap((r) => (r.serial ? [r.serial] : []));
  const elsewhere: Placed[] = serials.length ? (await prisma.nmsOnt.findMany({ where: { organizationId: d.organizationId, deviceId: { not: d.id }, serial: { in: serials } }, select: { id: true, deviceId: true, ponIfIndex: true, ontId: true, serial: true, customerId: true, device: { select: { name: true } } } }))
    .map((o) => ({ id: o.id, deviceId: o.deviceId, pon: o.ponIfIndex, ont: o.ontId, serial: o.serial, customerId: o.customerId, place: `${o.device.name} PON ${o.ponIfIndex} ONT ${o.ontId}` })) : [];
  const history = before.length ? lifecycleChanges(before, rows, d.id, [...removedHere, ...elsewhere]) : [];

  if (rows.length) {
    await prisma.$executeRaw`
      INSERT INTO "NmsOnt" (id, "organizationId", "deviceId", "ponIfIndex", "ontId", serial, description, model, "vendorCode", "seenAt", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), ${d.organizationId}::uuid, ${d.id}::uuid, v.pon, v.ont, v.serial, v.descr, v.model, v.maker, now(), now(), now()
      FROM unnest(${rows.map((r) => r.pon)}::float8[], ${rows.map((r) => r.ont)}::int[], ${rows.map((r) => r.serial)}::text[], ${rows.map((r) => r.description)}::text[],
        ${rows.map((r) => r.model)}::text[], ${rows.map((r) => vendorFromSerial(r.serial).code)}::text[]) AS v(pon, ont, serial, descr, model, maker)
      ON CONFLICT ("deviceId", "ponIfIndex", "ontId") DO UPDATE SET serial = EXCLUDED.serial, description = EXCLUDED.description,
        model = COALESCE(EXCLUDED.model, "NmsOnt".model), "vendorCode" = EXCLUDED."vendorCode", "updatedAt" = now()`;
  }
  if (history.length) {
    const ids = new Map((await prisma.nmsOnt.findMany({ where: { deviceId: d.id }, select: { id: true, ponIfIndex: true, ontId: true, customerId: true } })).map((o) => [`${o.ponIfIndex}.${o.ontId}`, o]));
    for (const h of history) {
      const o = ids.get(`${h.pon}.${h.ont}`); if (!o) continue;
      await prisma.nmsOntEvent.create({ data: { organizationId: d.organizationId, ontId: o.id, kind: h.kind, detail: h.detail.slice(0, 200) } });
      // A moved ONU keeps serving the same customer.
      if (h.kind === "MOVED" && h.carryCustomerFrom && !o.customerId) await prisma.nmsOnt.update({ where: { id: o.id }, data: { customerId: h.carryCustomerFrom, matchedBy: "MOVED" } });
    }
  }
  const matched = await matchOnts(d.organizationId, d.id);
  // New ONTs with no customer become discoveries, and the OLT's discovery alarm follows (T2).
  if (a.complete) { await noteNewOnts(d); await syncDiscoveryAlarm(d); }
  return { rows: rows.length, complete: a.complete && b.complete, error: a.error ?? b.error, matched };
}

const TOKEN = /[A-Za-z0-9._@-]+/g;

/**
 * Match ONTs to customers, never touching manual matches:
 *  1. by serial: the ONT serial recorded at installation (connection requests);
 *  2. by description: it contains a customer's account number or PPPoE user name
 *     as a whole word (at least 4 characters; a word that fits several customers is ignored).
 */
export async function matchOnts(organizationId: string, deviceId?: string) {
  const onts = await prisma.nmsOnt.findMany({ where: { organizationId, ...(deviceId ? { deviceId } : {}), customerId: null, matchedBy: null, status: { not: "REMOVED" } }, select: { id: true, ontId: true, ponIfIndex: true, serial: true, description: true } });
  if (!onts.length) return 0;
  const [installs, customers, subs] = await Promise.all([
    prisma.serviceRequest.findMany({ where: { organizationId, ontSerial: { not: null }, customerId: { not: null } }, select: { ontSerial: true, customerId: true } }),
    prisma.customer.findMany({ where: { organizationId }, select: { id: true, accountRef: true, name: true } }),
    prisma.subscription.findMany({ where: { organizationId, username: { not: null }, status: { not: "TERMINATED" } }, select: { username: true, customerId: true } }),
  ]);
  const bySerial = new Map(installs.map((i) => [normalizeSerial(i.ontSerial), i.customerId!]));
  const words = new Map<string, Set<string>>();
  const add = (word: string, customerId: string) => { const w = word.toLowerCase(); if (w.length < 4) return; const set = words.get(w) ?? new Set(); set.add(customerId); words.set(w, set); };
  for (const c of customers) {
    add(c.accountRef, c.id);
    // The account number alone ("IFB231" for "IFB231-OLUWASAYO-MOSES"), as staff write it on the OLT.
    for (const n of new Set([accountNumber(c.accountRef), accountNumber(c.name)])) if (n) add(n, c.id);
  }
  // What the OLT writes in each ONU's interface name, for ONTs whose own description is empty.
  const fromNames = deviceId ? await onuNameDescriptions(deviceId) : new Map<string, string>();
  for (const s of subs) add(s.username!, s.customerId);
  const updates: Array<{ id: string; customerId: string; by: string }> = [];
  for (const o of onts) {
    const serialHit = o.serial ? bySerial.get(normalizeSerial(o.serial)) : undefined;
    if (serialHit) { updates.push({ id: o.id, customerId: serialHit, by: "SERIAL" }); continue; }
    const hits = new Set<string>();
    const text = o.description || fromNames.get(`${o.ponIfIndex}:${o.ontId}`) || null;
    for (const t of text?.match(TOKEN) ?? []) { const set = words.get(t.toLowerCase()); if (set?.size === 1) hits.add([...set][0]); }
    const n = accountNumber(text);
    if (n) { const set = words.get(n); if (set?.size === 1) hits.add([...set][0]); }
    if (hits.size === 1) updates.push({ id: o.id, customerId: [...hits][0], by: "DESCRIPTION" });
  }
  for (const u of updates) await prisma.nmsOnt.update({ where: { id: u.id }, data: { customerId: u.customerId, matchedBy: u.by } });
  return updates.length;
}

/** The OLT's list of ONUs waiting unregistered (T2); makes without a checked auto-find table skip it. */
export async function readDiscovery(d: Device, s: Session, p: OltProfile) {
  if (!p.autofind) return { rows: 0, complete: true, error: null, added: 0, left: 0 };
  const read = await readAutofind(s, await ponMapper(d, p));
  const saved = await saveAutofind(d, read);
  await syncDiscoveryAlarm(d);
  return { rows: read.onus.length, complete: read.complete, error: read.error, ...saved };
}

/**
 * One pass over the OLTs: runs whatever is due on each (OLTs that are up, have
 * SNMP and a known make: Huawei, VSOL, ZTE). Returns what was done, for the poller's log.
 */
export async function runOntCycle(now = new Date()) {
  const olts = (await prisma.nmsDevice.findMany({ where: { kind: "OLT", state: "UP", snmpCredentials: { not: null }, organization: moduleWhere("monitoring") }, select: { id: true, organizationId: true, name: true, managementIp: true, snmpPort: true, snmpCredentials: true, kind: true, vendor: true, sysObjectId: true } }))
    .map((o) => ({ ...o, profile: profileFor(o) }));
  const results: OntTaskResult[] = [];
  for (const o of olts) {
    const d = o as Device;
    // Parts and temperatures (standard ENTITY tables, any make; T4).
    if (await claim(`ont.hardware.${d.id}`, HARDWARE_MS, now)) {
      const s = session(d);
      try { results.push({ device: d.name, task: "hardware", ...(await readOltHardware(d, s)) }); } finally { s.close(); }
    }
    if (!o.profile) continue;
    const count = await prisma.nmsOnt.count({ where: { deviceId: d.id } });
    const first = count === 0;
    const every = ontIntervals(count);
    const tasks: Array<"status" | "light" | "config" | "discover"> = [];
    if (await claim(`ont.status.${d.id}`, every.status, now)) tasks.push("status");
    const configDue = await claim(`ont.config.${d.id}`, every.config, now);
    if (first || configDue) tasks.push("config");
    if (!first && await claim(`ont.light.${d.id}`, every.light, now)) tasks.push("light");
    if (o.profile.autofind && await claim(`ont.discover.${d.id}`, every.status, now)) tasks.push("discover");
    if (!tasks.length) continue;
    const s = session(d);
    try {
      for (const task of tasks) {
        const r = task === "status" ? await readStatus(d, s, o.profile) : task === "light" ? await readLight(d, s, o.profile) : task === "discover" ? await readDiscovery(d, s, o.profile) : await readConfig(d, s, o.profile);
        results.push({ device: d.name, task, ...r });
      }
    } finally { s.close(); }
  }
  return results;
}
