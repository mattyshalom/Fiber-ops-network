import { decryptCredentials } from "@/lib/nms/credentials";
import { downCause, HUAWEI_ONT, isHuaweiOlt, lightDbm, normalizeSerial, ontIndex, ontSerial, runStatus, temperatureC } from "@/lib/nms/olt-huawei";
import { openSession } from "@/lib/nms/snmp";
import { walkSubtree, type Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";

/**
 * ONTs on OLTs (docs/p7-nms.md §26). OLTs answer big tables slowly (a 3,300-ONT
 * Huawei took about 15 s per column), so ONT data is read on its own schedule,
 * one column at a time, light levels one PON port at a time:
 *   status (online/offline, why it went down)   every NMS_ONT_STATUS_MINUTES (5)
 *   light (received/transmitted, temperature)   every NMS_ONT_LIGHT_MINUTES (30)
 *   serials and descriptions (+ customer match) every NMS_ONT_CONFIG_HOURS (6), and on the first run
 * Each task is claimed in NmsWorkerState first, so two pollers never read the same OLT at once.
 */

const STATUS_MS = Math.max(1, Number(process.env.NMS_ONT_STATUS_MINUTES) || 5) * 60_000;
const LIGHT_MS = Math.max(5, Number(process.env.NMS_ONT_LIGHT_MINUTES) || 30) * 60_000;
const CONFIG_MS = Math.max(1, Number(process.env.NMS_ONT_CONFIG_HOURS) || 6) * 3_600_000;

type Device = { id: string; organizationId: string; name: string; managementIp: string; snmpPort: number; snmpCredentials: string };
export type OntTaskResult = { device: string; task: "status" | "light" | "config"; rows: number; complete: boolean; error: string | null; wentOffline?: number; cameOnline?: number; matched?: number };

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

async function readColumn(s: Session, column: string, onValue: (key: string, pon: number, ont: number, value: unknown) => void) {
  return walkSubtree(s, column, (vb) => { const i = ontIndex(vb.oid, column); if (i) onValue(i.key, i.pon, i.ont, vb.value); });
}

/** Online / offline and why each ONT last went down. */
export async function readStatus(d: Device, s: Session) {
  const status = new Map<string, { pon: number; ont: number; status: string; code: number | null }>();
  const a = await readColumn(s, HUAWEI_ONT.runStatus, (key, pon, ont, v) => status.set(key, { pon, ont, status: runStatus(v), code: null }));
  const b = await readColumn(s, HUAWEI_ONT.lastDownCause, (key, _p, _o, v) => { const row = status.get(key); if (row) row.code = typeof v === "number" ? v : null; });
  const before = new Map((await prisma.nmsOnt.findMany({ where: { deviceId: d.id }, select: { ponIfIndex: true, ontId: true, status: true } })).map((o) => [`${o.ponIfIndex}.${o.ontId}`, o.status]));
  let wentOffline = 0; let cameOnline = 0;
  const rows = [...status.values()];
  for (const r of rows) {
    const was = before.get(`${r.pon}.${r.ont}`);
    if (was === "ONLINE" && r.status === "OFFLINE") wentOffline++;
    if (was === "OFFLINE" && r.status === "ONLINE") cameOnline++;
  }
  const started = new Date();
  if (rows.length) {
    await prisma.$executeRaw`
      INSERT INTO "NmsOnt" (id, "organizationId", "deviceId", "ponIfIndex", "ontId", status, "statusSince", "lastDownCode", "lastDownCause", "seenAt", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), ${d.organizationId}::uuid, ${d.id}::uuid, v.pon, v.ont, v.status, now(), v.code, v.cause, now(), now(), now()
      FROM unnest(${rows.map((r) => r.pon)}::float8[], ${rows.map((r) => r.ont)}::int[], ${rows.map((r) => r.status)}::text[], ${rows.map((r) => r.code)}::int[], ${rows.map((r) => downCause(r.code))}::text[]) AS v(pon, ont, status, code, cause)
      ON CONFLICT ("deviceId", "ponIfIndex", "ontId") DO UPDATE SET
        "statusSince" = CASE WHEN "NmsOnt".status IS DISTINCT FROM EXCLUDED.status THEN now() ELSE "NmsOnt"."statusSince" END,
        status = EXCLUDED.status, "lastDownCode" = EXCLUDED."lastDownCode", "lastDownCause" = EXCLUDED."lastDownCause", "seenAt" = now(), "updatedAt" = now()`;
  }
  // A complete read that no longer lists an ONT: it was removed from the OLT.
  if (a.complete && b.complete) await prisma.nmsOnt.updateMany({ where: { deviceId: d.id, seenAt: { lt: started }, status: { not: "REMOVED" } }, data: { status: "REMOVED", statusSince: new Date() } });
  return { rows: rows.length, complete: a.complete && b.complete, error: a.error ?? b.error, wentOffline, cameOnline };
}

/** Received / transmitted light and temperature, one PON port at a time (a slow port only loses its own readings). */
export async function readLight(d: Device, s: Session) {
  const pons = (await prisma.nmsOnt.findMany({ where: { deviceId: d.id, status: { not: "REMOVED" } }, distinct: ["ponIfIndex"], select: { ponIfIndex: true } })).map((p) => p.ponIfIndex);
  const light = new Map<string, { pon: number; ont: number; rx: number | null; tx: number | null; temp: number | null }>();
  let complete = true; let error: string | null = null;
  for (const pon of pons) {
    for (const [column, field] of [[HUAWEI_ONT.rxPower, "rx"], [HUAWEI_ONT.txPower, "tx"], [HUAWEI_ONT.temperature, "temp"]] as const) {
      const r = await walkSubtree(s, `${column}.${pon}`, (vb) => {
        const i = ontIndex(vb.oid, column); if (!i) return;
        const row = light.get(i.key) ?? { pon: i.pon, ont: i.ont, rx: null, tx: null, temp: null };
        if (field === "rx") row.rx = lightDbm(vb.value, "rx"); else if (field === "tx") row.tx = lightDbm(vb.value, "tx"); else row.temp = temperatureC(vb.value);
        light.set(i.key, row);
      }, { maxRepetitions: 10 });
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
export async function readConfig(d: Device, s: Session) {
  const cfg = new Map<string, { pon: number; ont: number; serial: string | null; description: string | null }>();
  const a = await readColumn(s, HUAWEI_ONT.serial, (key, pon, ont, v) => cfg.set(key, { pon, ont, serial: ontSerial(v), description: null }));
  const b = await readColumn(s, HUAWEI_ONT.description, (key, pon, ont, v) => {
    const row = cfg.get(key) ?? { pon, ont, serial: null, description: null };
    row.description = Buffer.isBuffer(v) ? v.toString("utf8").replace(/\0+$/, "").trim() || null : typeof v === "string" ? v.trim() || null : null;
    cfg.set(key, row);
  });
  const rows = [...cfg.values()];
  if (rows.length) {
    await prisma.$executeRaw`
      INSERT INTO "NmsOnt" (id, "organizationId", "deviceId", "ponIfIndex", "ontId", serial, description, "seenAt", "createdAt", "updatedAt")
      SELECT gen_random_uuid(), ${d.organizationId}::uuid, ${d.id}::uuid, v.pon, v.ont, v.serial, v.descr, now(), now(), now()
      FROM unnest(${rows.map((r) => r.pon)}::float8[], ${rows.map((r) => r.ont)}::int[], ${rows.map((r) => r.serial)}::text[], ${rows.map((r) => r.description)}::text[]) AS v(pon, ont, serial, descr)
      ON CONFLICT ("deviceId", "ponIfIndex", "ontId") DO UPDATE SET serial = EXCLUDED.serial, description = EXCLUDED.description, "updatedAt" = now()`;
  }
  const matched = await matchOnts(d.organizationId, d.id);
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
  const onts = await prisma.nmsOnt.findMany({ where: { organizationId, ...(deviceId ? { deviceId } : {}), customerId: null, matchedBy: null, status: { not: "REMOVED" } }, select: { id: true, serial: true, description: true } });
  if (!onts.length) return 0;
  const [installs, customers, subs] = await Promise.all([
    prisma.serviceRequest.findMany({ where: { organizationId, ontSerial: { not: null }, customerId: { not: null } }, select: { ontSerial: true, customerId: true } }),
    prisma.customer.findMany({ where: { organizationId }, select: { id: true, accountRef: true } }),
    prisma.subscription.findMany({ where: { organizationId, username: { not: null }, status: { not: "TERMINATED" } }, select: { username: true, customerId: true } }),
  ]);
  const bySerial = new Map(installs.map((i) => [normalizeSerial(i.ontSerial), i.customerId!]));
  const words = new Map<string, Set<string>>();
  const add = (word: string, customerId: string) => { const w = word.toLowerCase(); if (w.length < 4) return; const set = words.get(w) ?? new Set(); set.add(customerId); words.set(w, set); };
  for (const c of customers) add(c.accountRef, c.id);
  for (const s of subs) add(s.username!, s.customerId);
  const updates: Array<{ id: string; customerId: string; by: string }> = [];
  for (const o of onts) {
    const serialHit = o.serial ? bySerial.get(normalizeSerial(o.serial)) : undefined;
    if (serialHit) { updates.push({ id: o.id, customerId: serialHit, by: "SERIAL" }); continue; }
    const hits = new Set<string>();
    for (const t of o.description?.match(TOKEN) ?? []) { const set = words.get(t.toLowerCase()); if (set?.size === 1) hits.add([...set][0]); }
    if (hits.size === 1) updates.push({ id: o.id, customerId: [...hits][0], by: "DESCRIPTION" });
  }
  for (const u of updates) await prisma.nmsOnt.update({ where: { id: u.id }, data: { customerId: u.customerId, matchedBy: u.by } });
  return updates.length;
}

/**
 * One pass over the OLTs: runs whatever is due on each (Huawei OLTs that are up
 * and have SNMP). Returns what was done, for the poller's log.
 */
export async function runOntCycle(now = new Date()) {
  const olts = (await prisma.nmsDevice.findMany({ where: { kind: "OLT", state: "UP", snmpCredentials: { not: null } }, select: { id: true, organizationId: true, name: true, managementIp: true, snmpPort: true, snmpCredentials: true, kind: true, vendor: true, sysObjectId: true } }))
    .filter(isHuaweiOlt);
  const results: OntTaskResult[] = [];
  for (const o of olts) {
    const d = o as Device;
    const first = (await prisma.nmsOnt.count({ where: { deviceId: d.id } })) === 0;
    const tasks: Array<"status" | "light" | "config"> = [];
    if (await claim(`ont.status.${d.id}`, STATUS_MS, now)) tasks.push("status");
    const configDue = await claim(`ont.config.${d.id}`, CONFIG_MS, now);
    if (first || configDue) tasks.push("config");
    if (!first && await claim(`ont.light.${d.id}`, LIGHT_MS, now)) tasks.push("light");
    if (!tasks.length) continue;
    const s = session(d);
    try {
      for (const task of tasks) {
        const r = task === "status" ? await readStatus(d, s) : task === "light" ? await readLight(d, s) : await readConfig(d, s);
        results.push({ device: d.name, task, ...r });
      }
    } finally { s.close(); }
  }
  return results;
}
