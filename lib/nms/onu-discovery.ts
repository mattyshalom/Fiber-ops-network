import { Prisma } from "@prisma/client";
import { normalizeSerial, ontIndex, ontSerial } from "@/lib/nms/olt-huawei";
import { VSOL_AUTOFIND } from "@/lib/nms/olt-vsol";
import { walkSubtree, type Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";

/**
 * ONU discovery (docs/p13-operations-platform-plan.md T2). Reads only; nothing is sent to an OLT.
 *
 *   - Waiting ONUs: the OLT's auto-find list of ONUs plugged in but not registered (VSOL
 *     gOnuAutoFind tables; read every status cycle, normally empty). Not available for other
 *     makes yet: their auto-find tables have not been checked on a real OLT.
 *   - New ONTs: ONTs that appear in the OLT's registered list after discovery was switched on
 *     for that OLT (OLTs that register new ONUs by themselves, any make).
 *   - The ONT list's history: registered, serial changed (replacement), moved (another port or
 *     OLT: the customer link follows), removed. Kept a year.
 *   - Duplicate serials across ports and OLTs.
 *   - One alarm per OLT ("ONU_DISCOVERED", warning) while anything there needs a person.
 */

/** The maker from the serial's 4 letters (ZTEGDA515910 → ZTE). */
const MAKERS: Record<string, string> = {
  ZTEG: "ZTE", HWTC: "Huawei", VSOL: "VSOL", ALCL: "Nokia", FHTT: "FiberHome", TPLG: "TP-Link", GPON: "Generic", SKYW: "Skyworth",
  NBEL: "Nokia Bell", DLNK: "D-Link", ZNTS: "Zhone", HALN: "HALNy", UBNT: "Ubiquiti", CDTC: "C-Data", BDCM: "Broadcom", XPON: "Generic",
};
export function vendorFromSerial(serial: string | null | undefined): { code: string | null; name: string | null } {
  const m = /^([A-Z]{4})[0-9A-F]{8}$/.exec((serial ?? "").toUpperCase());
  return m ? { code: m[1], name: MAKERS[m[1]] ?? m[1] } : { code: null, name: null };
}

/** An auto-find serial, binary (4 letters + 4 bytes) or text, in the label form. */
export function discoverySerial(v: unknown): string | null {
  if (Buffer.isBuffer(v) && v.length === 8) return ontSerial(v);
  const t = Buffer.isBuffer(v) ? v.toString("latin1").replace(/\0+$/, "") : typeof v === "string" ? v : "";
  return normalizeSerial(t.trim()) || null;
}
const text = (v: unknown) => {
  const t = (Buffer.isBuffer(v) ? v.toString("latin1").replace(/\0+$/, "") : typeof v === "string" ? v : typeof v === "number" ? String(v) : "").trim();
  return t && !/^(n\/a|unknown|none)$/i.test(t) ? t.slice(0, 80) : null;
};
export const modelText = text;

type Device = { id: string; organizationId: string; name: string };
export type WaitingOnu = { pon: number; findIndex: number; serial: string; state: number | null; loid: string | null; model: string | null; firmware: string | null };

/** Read the OLT's auto-find list (VSOL). `ponOf` maps the PON number to the port's ifIndex. */
export async function readAutofind(s: Session, ponOf: (pon: number) => number) {
  const rows = new Map<string, WaitingOnu>();
  const col = (column: string, put: (row: WaitingOnu, v: unknown) => void, create: boolean) => walkSubtree(s, column, (vb) => {
    const i = ontIndex(vb.oid, column); if (!i) return;
    let row = rows.get(i.key);
    if (!row && create) { row = { pon: ponOf(i.pon), findIndex: i.ont, serial: "", state: null, loid: null, model: null, firmware: null }; rows.set(i.key, row); }
    if (row) put(row, vb.value);
  });
  const results = [
    await col(VSOL_AUTOFIND.baseSerial, (r, v) => { r.serial = discoverySerial(v) ?? ""; }, true),
    await col(VSOL_AUTOFIND.baseState, (r, v) => { r.state = typeof v === "number" ? v : null; }, false),
    await col(VSOL_AUTOFIND.detailLoid, (r, v) => { r.loid = text(v); }, false),
    await col(VSOL_AUTOFIND.detailModel, (r, v) => { r.model = text(v); }, false),
    await col(VSOL_AUTOFIND.detailVersion, (r, v) => { r.firmware = text(v); }, false),
  ];
  return {
    onus: [...rows.values()].filter((r) => r.serial),
    complete: results.every((r) => r.complete),
    error: results.find((r) => !r.complete)?.error ?? null,
  };
}

/** Record what the auto-find list shows now. Only a complete read closes rows that left the list. */
export async function saveAutofind(d: Device, read: { onus: WaitingOnu[]; complete: boolean }, now = new Date()) {
  let added = 0;
  for (const o of read.onus) {
    const maker = vendorFromSerial(o.serial);
    const existing = await prisma.ontDiscovery.findUnique({ where: { deviceId_serial: { deviceId: d.id, serial: o.serial } }, select: { id: true, stage: true } });
    const fields = { ponIfIndex: o.pon, findIndex: o.findIndex, findState: o.state, loid: o.loid, model: o.model, firmware: o.firmware, vendorCode: maker.code, lastSeenAt: now };
    if (existing) {
      // Back in the list (unplugged and plugged in again, or deregistered): waiting again.
      await prisma.ontDiscovery.update({ where: { id: existing.id }, data: { ...fields, stage: "UNREGISTERED", ...(existing.stage !== "UNREGISTERED" ? { reviewedAt: null, reviewedById: null, reviewNote: null } : {}) } });
    } else {
      await prisma.ontDiscovery.create({ data: { organizationId: d.organizationId, deviceId: d.id, serial: o.serial, source: "UNREGISTERED", stage: "UNREGISTERED", firstSeenAt: now, ...fields } });
      added += 1;
    }
  }
  let left = 0;
  if (read.complete) {
    const listed = read.onus.map((o) => o.serial);
    const gone = await prisma.ontDiscovery.findMany({ where: { deviceId: d.id, stage: "UNREGISTERED", serial: { notIn: listed } }, select: { id: true, serial: true } });
    for (const g of gone) {
      const ont = await registeredOnt(d.organizationId, g.serial);
      await prisma.ontDiscovery.update({ where: { id: g.id }, data: ont ? { stage: "REGISTERED", ontRecordId: ont.id } : { stage: "GONE" } });
      left += 1;
    }
  }
  return { added, left };
}

async function registeredOnt(organizationId: string, serial: string) {
  return prisma.nmsOnt.findFirst({ where: { organizationId, serial, status: { not: "REMOVED" } }, orderBy: { seenAt: "desc" }, select: { id: true } });
}

const SINCE_KEY = (deviceId: string) => `ont.discovery.since.${deviceId}`;

/**
 * After a serial read: ONTs that appeared since discovery was switched on for this OLT and serve
 * no customer become "new ONT" discoveries; waiting ones that are now registered move on. The
 * first call for an OLT only records the moment (the ONTs already there are not "new").
 */
export async function noteNewOnts(d: Device, now = new Date()) {
  const key = SINCE_KEY(d.id);
  const state = await prisma.nmsWorkerState.findUnique({ where: { key } });
  if (!state) { await prisma.nmsWorkerState.create({ data: { key, value: now.toISOString() } }); return 0; }
  const since = new Date(state.value);
  const fresh = await prisma.nmsOnt.findMany({
    where: { deviceId: d.id, createdAt: { gt: since }, serial: { not: null }, status: { not: "REMOVED" }, discoveries: { none: {} } },
    select: { id: true, serial: true, ponIfIndex: true, model: true, vendorCode: true, customerId: true, createdAt: true },
  });
  let added = 0;
  for (const o of fresh) {
    const serial = o.serial!;
    const waiting = await prisma.ontDiscovery.findUnique({ where: { deviceId_serial: { deviceId: d.id, serial } }, select: { id: true } });
    if (waiting) { await prisma.ontDiscovery.update({ where: { id: waiting.id }, data: { stage: "REGISTERED", ontRecordId: o.id, lastSeenAt: now } }); continue; }
    // Matched to a customer straight away (serial recorded at installation): nothing to do.
    if (o.customerId) continue;
    await prisma.ontDiscovery.create({ data: { organizationId: d.organizationId, deviceId: d.id, serial, source: "NEW_ONT", stage: "REGISTERED", ponIfIndex: o.ponIfIndex, ontRecordId: o.id, vendorCode: o.vendorCode, model: o.model, firstSeenAt: o.createdAt, lastSeenAt: now } }).catch((e) => {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    });
    added += 1;
  }
  return added;
}

/** Discoveries that still need a person: waiting unregistered, or registered with no customer; not dismissed. */
export function needsAttentionWhere(organizationId: string, deviceId?: string): Prisma.OntDiscoveryWhereInput {
  return {
    organizationId, ...(deviceId ? { deviceId } : {}), reviewedAt: null,
    OR: [{ stage: "UNREGISTERED" }, { stage: "REGISTERED", ont: { customerId: null, status: { not: "REMOVED" } } }],
  };
}

/** One warning alarm per OLT while it has ONUs needing a person; cleared when none are left. */
export async function syncDiscoveryAlarm(d: Device, now = new Date()) {
  const [waiting, fresh] = await Promise.all([
    prisma.ontDiscovery.count({ where: { ...needsAttentionWhere(d.organizationId, d.id), stage: "UNREGISTERED" } }),
    prisma.ontDiscovery.count({ where: { ...needsAttentionWhere(d.organizationId, d.id), stage: "REGISTERED" } }),
  ]);
  const open = await prisma.nmsAlarm.findFirst({ where: { deviceId: d.id, type: "ONU_DISCOVERED", state: { not: "CLEARED" } } });
  const n = waiting + fresh;
  if (!n) {
    if (open) await prisma.$transaction([
      prisma.nmsAlarm.update({ where: { id: open.id }, data: { state: "CLEARED", clearedAt: now } }),
      prisma.nmsAlarmEvent.create({ data: { organizationId: d.organizationId, alarmId: open.id, kind: "CLEARED", at: now, note: "No new ONUs are waiting." } }),
    ]);
    return;
  }
  const parts = [waiting ? `${waiting} waiting to be registered` : null, fresh ? `${fresh} new with no customer` : null].filter(Boolean).join(", ");
  const title = `${d.name}: ${n} new ONU${n === 1 ? "" : "s"} (${parts})`;
  const detail = "See Network monitoring → ONU discovery. Register the waiting ones on the OLT (or dismiss them), and link new ones to their customers.";
  if (open) {
    if (open.title !== title) await prisma.nmsAlarm.update({ where: { id: open.id }, data: { title, lastSeenAt: now } });
    else await prisma.nmsAlarm.update({ where: { id: open.id }, data: { lastSeenAt: now } });
    return;
  }
  await prisma.$transaction(async (tx) => {
    const created = await tx.nmsAlarm.create({ data: { organizationId: d.organizationId, deviceId: d.id, type: "ONU_DISCOVERED", severity: "WARNING", title, detail, openedAt: now, lastSeenAt: now } });
    await tx.nmsAlarmEvent.create({ data: { organizationId: d.organizationId, alarmId: created.id, kind: "OPENED", at: now } });
  });
}

/** Serials listed more than once (on different ports or OLTs) in the organization. */
export async function duplicateSerials(organizationId: string) {
  const rows = await prisma.$queryRaw<Array<{ serial: string; n: bigint }>>`
    SELECT serial, count(*) AS n FROM "NmsOnt" WHERE "organizationId" = ${organizationId}::uuid AND serial IS NOT NULL AND status <> 'REMOVED'
    GROUP BY serial HAVING count(*) > 1 ORDER BY serial LIMIT 50`;
  if (!rows.length) return [];
  const onts = await prisma.nmsOnt.findMany({ where: { organizationId, serial: { in: rows.map((r) => r.serial) }, status: { not: "REMOVED" } },
    select: { id: true, serial: true, ponIfIndex: true, ontId: true, status: true, seenAt: true, device: { select: { id: true, name: true } }, customer: { select: { id: true, accountRef: true, name: true } } } });
  return rows.map((r) => ({ serial: r.serial, onts: onts.filter((o) => o.serial === r.serial) }));
}

/**
 * The ONT list's history, from one serial read: what was there before (`before`) and what the
 * OLT lists now (`now`). Pure; unit-tested. A different serial at the same place is a
 * replacement; a serial now at another place (this OLT or another) has moved.
 */
export type Placed = { id: string; deviceId: string; pon: number; ont: number; serial: string | null; customerId: string | null; place: string };
export function lifecycleChanges(before: Placed[], now: Array<{ pon: number; ont: number; serial: string | null }>, deviceId: string, elsewhere: Placed[] = []) {
  const at = new Map(before.map((b) => [`${b.pon}.${b.ont}`, b]));
  const events: Array<{ pon: number; ont: number; kind: "SERIAL_CHANGED" | "MOVED"; detail: string; carryCustomerFrom?: string }> = [];
  const oldBySerial = new Map<string, Placed>();
  for (const b of [...before, ...elsewhere]) if (b.serial) oldBySerial.set(b.serial, b);
  for (const n of now) {
    if (!n.serial) continue;
    const prev = at.get(`${n.pon}.${n.ont}`);
    if (prev?.serial === n.serial) continue;
    if (prev?.serial && prev.serial !== n.serial) events.push({ pon: n.pon, ont: n.ont, kind: "SERIAL_CHANGED", detail: `${prev.serial} → ${n.serial}` });
    const old = oldBySerial.get(n.serial);
    if (old && !(old.deviceId === deviceId && old.pon === n.pon && old.ont === n.ont)) {
      events.push({ pon: n.pon, ont: n.ont, kind: "MOVED", detail: `from ${old.place}`, carryCustomerFrom: old.customerId ?? undefined });
    }
  }
  return events;
}
