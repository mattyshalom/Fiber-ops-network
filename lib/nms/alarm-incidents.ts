import type { IncidentCategory, IncidentSeverity, Prisma } from "@prisma/client";
import { z } from "zod";
import { incidentLabel } from "@/lib/incident-ref";
import { fibreImpact, type FibreImpact } from "@/lib/nms/fibre-impact";
import { ontsBehindAlarm } from "@/lib/nms/ont-alarms";
import { hasModule } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Alarms and incidents (docs/p7-nms.md §25, docs/p13-operations-platform-plan.md T3).
 *
 * `alarmIncidentDraft` builds the incident for an alarm: who is behind it (fibre records, or the
 * ONTs that dropped for a PON alarm), the place, category and severity. The alarm's
 * **Open incident** button uses it, and so does the notifier when the organization turns on
 * automatic incidents:
 *   - only alarms still open after a delay (a blip opens nothing), not suppressed (maintenance,
 *     or an upstream device already down), of the chosen types;
 *   - a port-down alarm only when the port feeds recorded fibre or customers;
 *   - an alarm joins the open automatic incident for the same device (device-down covers every
 *     alarm of that device; otherwise the same port) instead of opening another;
 *   - incidents are opened for the NOC with customer messages OFF; staff turn them on;
 *   - when every linked alarm has cleared, the incident is marked so (history entry), and staff
 *     confirm with customers and resolve it; it never closes by itself.
 */

export const ALARM_INCIDENT_TYPES = ["DEVICE_DOWN", "PON_LOS", "PON_POWER", "INTERFACE_DOWN"] as const;
export const alarmIncidentSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** Only alarms still open this long. */
  delayMinutes: z.number().int().min(1).max(240).default(5),
  types: z.array(z.enum(ALARM_INCIDENT_TYPES)).min(1).default([...ALARM_INCIDENT_TYPES]),
}).strict();
export type AlarmIncidentSettings = z.infer<typeof alarmIncidentSettingsSchema>;
export function readAlarmIncidentSettings(settings: unknown): AlarmIncidentSettings {
  const parsed = alarmIncidentSettingsSchema.safeParse((settings as { alarmIncidents?: unknown } | null)?.alarmIncidents ?? {});
  return parsed.success ? parsed.data : alarmIncidentSettingsSchema.parse({});
}

const MAX_INCIDENT_CUSTOMERS = 100; // the incident form's limit
const OPEN_INCIDENT = ["OPEN", "ACKNOWLEDGED", "IN_PROGRESS", "AWAITING_CUSTOMER"] as const;
const IMPACT_TYPES = new Set(["INTERFACE_DOWN", "DEVICE_DOWN", "PON_LOS", "PON_POWER"]);

export type IncidentDraft = {
  assetId: string | null; deviceId: string; servingPopId: string | null; regionId: string | null;
  title: string; description: string; category: IncidentCategory; severity: IncidentSeverity; customerIds: string[];
};

export class AlarmImpactError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

/** The fibre and customers behind an alarm, and the incident to open for it. */
export async function alarmIncidentDraft(organizationId: string, alarmId: string): Promise<{ scope: "DEVICE" | "PON" | "PORT"; impact: FibreImpact; draft: IncidentDraft }> {
  const alarm = await prisma.nmsAlarm.findFirst({
    where: { id: alarmId, organizationId },
    select: { id: true, type: true, title: true, detail: true, openedAt: true, interfaceId: true,
      device: { select: { id: true, name: true, siteAsset: { select: { id: true, code: true, name: true, type: true, project: { select: { regionId: true } } } } } } },
  });
  if (!alarm) throw new AlarmImpactError("Alarm not found.", 404);
  if (!IMPACT_TYPES.has(alarm.type)) throw new AlarmImpactError("Only port-down, device-down and PON alarms have a fibre impact.");
  const pon = alarm.type === "PON_LOS" || alarm.type === "PON_POWER";

  const ports = await prisma.nmsInterface.findMany({
    where: alarm.type === "INTERFACE_DOWN" || pon ? { id: alarm.interfaceId ?? undefined, organizationId } : { deviceId: alarm.device.id, OR: [{ fiberEndpointId: { not: null } }, { extraFibres: { some: {} } }, { customerId: { not: null } }] },
    select: { id: true, name: true, fiberEndpointId: true, customerId: true, extraFibres: { select: { endpointId: true } } },
  });
  const impact = await fibreImpact(organizationId, ports);
  if (pon) {
    // A PON alarm knows exactly who is down: the customers of the ONTs that dropped (§27).
    const onts = await ontsBehindAlarm({ deviceId: alarm.device.id, interfaceId: alarm.interfaceId, type: alarm.type, openedAt: alarm.openedAt });
    impact.customers = onts.flatMap((o) => (o.customer ? [{ id: o.customer.id, accountRef: o.customer.accountRef, name: o.customer.name, status: o.customer.status, via: `ONT ${o.ontId}${o.serial ? ` (${o.serial})` : ""}` }] : []));
  }

  // The first box (or cable) on the affected fibre, else the PoP.
  const site = alarm.device.siteAsset;
  const assetId = impact.boxes[0]?.id ?? impact.cables[0]?.id ?? site?.id ?? null;
  const active = impact.customers.filter((c) => c.status === "ACTIVE");
  const attached = active.slice(0, MAX_INCIDENT_CUSTOMERS);
  const n = impact.customers.length;
  const lines = [
    `${alarm.title} (network monitoring alarm, since ${alarm.openedAt.toISOString().slice(0, 16).replace("T", " ")} UTC).`,
    alarm.detail,
    impact.links.length ? `Fibre: ${impact.links.map((l) => `${l.interfaceName} lights ${l.strand}${l.farEnd ? ` towards ${l.farEnd}` : ""}`).join("; ")}.` : null,
    n ? `${n} customer${n === 1 ? "" : "s"} behind it${active.length > attached.length ? ` (the first ${attached.length} active ones are attached)` : ""}.` : "No customers are recorded behind it.",
    impact.boxes.length ? `Boxes on the path: ${impact.boxes.slice(0, 12).map((b) => b.code).join(", ")}${impact.boxes.length > 12 ? " …" : ""}.` : null,
    impact.stops.length ? `Records stop at: ${impact.stops.map((s) => s.label).join("; ")} — more customers may be affected.` : null,
  ].filter(Boolean);

  return {
    scope: alarm.type === "DEVICE_DOWN" ? "DEVICE" : pon ? "PON" : "PORT",
    impact,
    draft: {
      // The incident points at the device itself, so no map asset or region is needed (docs/p11-modules.md §6).
      assetId, deviceId: alarm.device.id, servingPopId: site?.type === "POP" ? site.id : null, regionId: site?.project?.regionId ?? null,
      title: `${alarm.title}${n ? ` — ${n} customer${n === 1 ? "" : "s"} affected` : ""}`.slice(0, 160),
      description: lines.join("\n").slice(0, 5000),
      category: alarm.type === "DEVICE_DOWN" ? "EQUIPMENT_FAILURE" : alarm.type === "PON_LOS" ? "CABLE_DAMAGE" : alarm.type === "PON_POWER" ? "POWER_FAILURE" : "SERVICE_OUTAGE",
      severity: n >= 50 ? "CRITICAL" : n >= 10 ? "HIGH" : n > 0 ? "MEDIUM" : "LOW",
      customerIds: attached.map((c) => c.id),
    },
  };
}

const SEVERITY_RANK: Record<IncidentSeverity, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };

async function alarmNote(tx: Prisma.TransactionClient, alarm: { id: string; organizationId: string }, note: string, at: Date) {
  await tx.nmsAlarmEvent.create({ data: { organizationId: alarm.organizationId, alarmId: alarm.id, kind: "NOTE", at, note: note.slice(0, 500) } });
}

/** Link an alarm to an incident someone opened by hand from it (the alarm's Open incident button). */
export async function linkAlarmToIncident(organizationId: string, alarmId: string, incidentId: string, actorId: string) {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const r = await tx.nmsAlarm.updateMany({ where: { id: alarmId, organizationId, incidentId: null }, data: { incidentId, incidentDecidedAt: now } });
    if (r.count) await tx.nmsAlarmEvent.create({ data: { organizationId, alarmId, kind: "NOTE", at: now, actorId, note: "Incident opened from this alarm." } });
  });
}

type Candidate = { id: string; organizationId: string; deviceId: string; interfaceId: string | null; type: string; title: string; parentAlarmId: string | null };

/** Open or join an incident for one alarm, or record why not. Returns what happened. */
export async function decideAlarmIncident(alarm: Candidate, now = new Date()): Promise<"OPENED" | "JOINED" | "SKIPPED"> {
  const { draft, impact } = await alarmIncidentDraft(alarm.organizationId, alarm.id);

  // A port that feeds nothing recorded is not worth an incident on its own.
  if (alarm.type === "INTERFACE_DOWN" && !impact.customers.length && !impact.links.length) {
    await prisma.$transaction(async (tx) => {
      await tx.nmsAlarm.update({ where: { id: alarm.id }, data: { incidentDecidedAt: now } });
      await alarmNote(tx, alarm, "No incident opened automatically: this port feeds no recorded fibre or customers.", now);
    });
    return "SKIPPED";
  }

  return prisma.$transaction(async (tx) => {
    // Still undecided? (another cycle or a person may have acted meanwhile)
    const fresh = await tx.nmsAlarm.findUnique({ where: { id: alarm.id }, select: { incidentId: true, incidentDecidedAt: true, state: true, suppressedReason: true } });
    if (!fresh || fresh.incidentId || fresh.incidentDecidedAt || fresh.state === "CLEARED" || fresh.suppressedReason) return "SKIPPED" as const;

    // An open automatic incident for the same device: device-down covers all its alarms, else the same port.
    const existing = await tx.incident.findFirst({
      where: { organizationId: alarm.organizationId, fromAlarm: true, status: { in: [...OPEN_INCIDENT] }, deviceId: alarm.deviceId,
        alarms: { some: alarm.type === "DEVICE_DOWN" ? { deviceId: alarm.deviceId } : { OR: [{ type: "DEVICE_DOWN" }, { interfaceId: alarm.interfaceId }] } } },
      orderBy: { createdAt: "asc" },
      select: { id: true, title: true, severity: true, asset: { select: { code: true } }, device: { select: { name: true } } },
    });
    if (existing) {
      await tx.nmsAlarm.update({ where: { id: alarm.id }, data: { incidentId: existing.id, incidentDecidedAt: now } });
      const known = new Set((await tx.incidentCustomer.findMany({ where: { incidentId: existing.id }, select: { customerId: true } })).map((c) => c.customerId));
      const add = draft.customerIds.filter((id) => !known.has(id)).slice(0, Math.max(0, MAX_INCIDENT_CUSTOMERS - known.size));
      if (add.length) await tx.incidentCustomer.createMany({ data: add.map((customerId) => ({ organizationId: alarm.organizationId, incidentId: existing.id, customerId })), skipDuplicates: true });
      const severity = SEVERITY_RANK[draft.severity] > SEVERITY_RANK[existing.severity] ? draft.severity : existing.severity;
      await tx.incident.update({ where: { id: existing.id }, data: { severity, alarmsClearedAt: null, version: { increment: 1 } } });
      const label = incidentLabel(existing);
      await tx.auditEvent.create({ data: { organizationId: alarm.organizationId, actorId: null, action: "INCIDENT_ALARM_JOINED", entityType: "Incident", entityId: existing.id,
        details: { label, searchText: `${label} ${alarm.title}`, note: `Monitoring alarm added: ${alarm.title}${add.length ? ` (${add.length} more customer${add.length === 1 ? "" : "s"})` : ""}.` } } });
      await alarmNote(tx, alarm, `Added to the open incident "${existing.title}".`, now);
      return "JOINED" as const;
    }

    const incident = await tx.incident.create({
      data: {
        organizationId: alarm.organizationId, assetId: draft.assetId, deviceId: draft.deviceId, regionId: draft.regionId, servingPopId: draft.servingPopId,
        reportedById: null, currentTeam: "NOC", title: draft.title, description: `${draft.description}\n\nOpened automatically by network monitoring. Customer messages are off for this incident until staff turn them on.`.slice(0, 5000),
        category: draft.category, severity: draft.severity, fromAlarm: true, customerNoticesOff: true,
        customers: draft.customerIds.length ? { create: draft.customerIds.map((customerId) => ({ organizationId: alarm.organizationId, customerId })) } : undefined,
      },
      select: { id: true, title: true, description: true, category: true, severity: true, asset: { select: { code: true, name: true } }, device: { select: { name: true } } },
    });
    await tx.nmsAlarm.update({ where: { id: alarm.id }, data: { incidentId: incident.id, incidentDecidedAt: now } });
    const label = incidentLabel(incident);
    await tx.auditEvent.create({ data: { organizationId: alarm.organizationId, actorId: null, action: "INCIDENT_REPORTED", entityType: "Incident", entityId: incident.id,
      details: { label, automatic: true, searchText: `${label} ${incident.device?.name ?? ""} ${incident.category} ${incident.severity} automatic monitoring`,
        changes: { status: { from: "—", to: "OPEN" }, team: { from: "—", to: "NOC" }, affectedCustomers: { from: [], to: `${draft.customerIds.length} attached` } } } } });
    await alarmNote(tx, alarm, `Incident opened automatically: ${incident.title}`, now);
    return "OPENED" as const;
  });
}

/**
 * One pass for every organization that turned automatic incidents on (the notifier calls it).
 * Also marks incidents whose alarms have all cleared, and un-marks them if an alarm comes back.
 */
export async function runAlarmIncidents(now = new Date()) {
  const result = { opened: 0, joined: 0, skipped: 0, cleared: 0, failed: 0 };
  const orgs = await prisma.organization.findMany({ where: { suspendedAt: null }, select: { id: true, settings: true } });
  for (const org of orgs) {
    const s = readAlarmIncidentSettings(org.settings);
    if (s.enabled && await hasModule(org.id, "incidents") && await hasModule(org.id, "monitoring")) {
      const candidates = await prisma.nmsAlarm.findMany({
        where: { organizationId: org.id, state: { in: ["OPEN", "ACKNOWLEDGED"] }, suppressedReason: null, incidentId: null, incidentDecidedAt: null, type: { in: s.types }, openedAt: { lte: new Date(now.getTime() - s.delayMinutes * 60_000) } },
        // Device-down first, so the alarms of the same device join its incident.
        orderBy: [{ openedAt: "asc" }],
        select: { id: true, organizationId: true, deviceId: true, interfaceId: true, type: true, title: true, parentAlarmId: true },
        take: 50,
      });
      candidates.sort((a, b) => Number(b.type === "DEVICE_DOWN") - Number(a.type === "DEVICE_DOWN"));
      for (const alarm of candidates) {
        try {
          const r = await decideAlarmIncident(alarm, now);
          if (r === "OPENED") result.opened += 1; else if (r === "JOINED") result.joined += 1; else result.skipped += 1;
        } catch (error) {
          result.failed += 1;
          console.error(`[alarm-incidents] alarm ${alarm.id}:`, error instanceof Error ? error.message : error);
        }
      }
    }
    result.cleared += await markClearedIncidents(org.id, now);
  }
  return result;
}

/** Incidents opened from alarms: note when all their alarms have cleared (and when one returns). */
export async function markClearedIncidents(organizationId: string, now = new Date()) {
  const incidents = await prisma.incident.findMany({
    where: { organizationId, fromAlarm: true, status: { in: [...OPEN_INCIDENT] }, alarms: { some: {} } },
    select: { id: true, title: true, alarmsClearedAt: true, asset: { select: { code: true } }, device: { select: { name: true } }, alarms: { select: { state: true, clearedAt: true } } },
  });
  let changed = 0;
  for (const i of incidents) {
    const allClear = i.alarms.every((a) => a.state === "CLEARED");
    if (allClear === !!i.alarmsClearedAt) continue;
    const label = incidentLabel(i);
    const lastClear = allClear ? new Date(Math.max(...i.alarms.map((a) => a.clearedAt?.getTime() ?? now.getTime()))) : null;
    await prisma.$transaction([
      prisma.incident.update({ where: { id: i.id }, data: { alarmsClearedAt: lastClear } }),
      prisma.auditEvent.create({ data: { organizationId, actorId: null, action: allClear ? "INCIDENT_ALARMS_CLEARED" : "INCIDENT_ALARM_RETURNED", entityType: "Incident", entityId: i.id,
        details: { label, searchText: label, note: allClear ? "Every monitoring alarm for this incident has cleared. Confirm with the affected customers, then resolve it." : "A monitoring alarm for this incident is back." } } }),
    ]);
    changed += 1;
  }
  return changed;
}
