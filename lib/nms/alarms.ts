import type { NmsAlarm, Prisma } from "@prisma/client";
import { AUDIT } from "@/lib/audit-events";
import { alarmKey, type RuleResult, type Thresholds } from "@/lib/nms/alarm-rules";
import { prisma } from "@/lib/prisma";

/**
 * Alarms in the database (rules: lib/nms/alarm-rules.ts).
 *
 * - syncDeviceAlarms: after a poll, open, reopen (flapping) and clear the
 *   device's alarms to match the rules' answer.
 * - correlateAlarms: after a poll cycle, mark alarms that should be recorded
 *   but not announced: devices in a maintenance window, and devices (or ports)
 *   behind an upstream device that is down, filed under that root-cause alarm.
 * Every change is written to NmsAlarmEvent, the timeline browsers follow.
 */

type Tx = Prisma.TransactionClient;
const OPEN_STATES = { not: "CLEARED" } as const;

async function event(tx: Tx, alarm: { id: string; organizationId: string }, kind: string, at: Date, actorId: string | null = null, note: string | null = null) {
  await tx.nmsAlarmEvent.create({ data: { organizationId: alarm.organizationId, alarmId: alarm.id, kind, at, actorId, note } });
}

export async function syncDeviceAlarms(input: {
  organizationId: string; deviceId: string; deviceName: string; uptimeSeconds: number | null;
  result: RuleResult; thresholds: Thresholds; now: Date;
}): Promise<boolean> {
  const { organizationId, deviceId, result, thresholds, now } = input;
  return prisma.$transaction(async (tx) => {
    let changed = false;
    const open = await tx.nmsAlarm.findMany({ where: { deviceId, state: OPEN_STATES } });
    const byKey = new Map(open.map((a) => [alarmKey(a.type, a.interfaceId), a]));
    const flapSince = new Date(now.getTime() - thresholds.flapWindowMinutes * 60_000);

    const openOrReopen = async (desired: { key: string; type: string; interfaceId: string | null; severity: NmsAlarm["severity"]; title: string; detail: string | null }) => {
      const recent = thresholds.flapWindowMinutes > 0
        ? await tx.nmsAlarm.findFirst({ where: { deviceId, type: desired.type, interfaceId: desired.interfaceId, state: "CLEARED", clearedAt: { gte: flapSince } }, orderBy: { clearedAt: "desc" } })
        : null;
      if (recent) {
        const reopened = await tx.nmsAlarm.update({
          where: { id: recent.id },
          // openedAt restarts so "since" and durations describe this episode; the timeline keeps the earlier ones.
          data: { state: "OPEN", openedAt: now, clearedAt: null, clearedById: null, acknowledgedAt: null, acknowledgedById: null, occurrences: { increment: 1 }, lastSeenAt: now, severity: desired.severity, title: desired.title, detail: desired.detail, suppressedReason: null, parentAlarmId: null },
        });
        await event(tx, reopened, "REOPENED", now, null, `Back within ${thresholds.flapWindowMinutes} min (occurrence ${reopened.occurrences}).`);
      } else {
        const created = await tx.nmsAlarm.create({
          data: { organizationId, deviceId, interfaceId: desired.interfaceId, type: desired.type, severity: desired.severity, title: desired.title, detail: desired.detail, openedAt: now, lastSeenAt: now },
        });
        await event(tx, created, "OPENED", now);
      }
      changed = true;
    };

    for (const desired of result.desired) {
      const existing = byKey.get(desired.key);
      if (existing) {
        await tx.nmsAlarm.update({ where: { id: existing.id }, data: { lastSeenAt: now, title: desired.title, detail: desired.detail, severity: desired.severity } });
        byKey.delete(desired.key);
      } else {
        await openOrReopen(desired);
      }
    }

    // Conditions this poll could see that are no longer there.
    for (const alarm of byKey.values()) {
      if (alarm.type === "DEVICE_REBOOTED") continue;
      if (!result.evaluated.has(alarm.type as never)) continue;
      await tx.nmsAlarm.update({ where: { id: alarm.id }, data: { state: "CLEARED", clearedAt: now } });
      await event(tx, alarm, "CLEARED", now);
      changed = true;
    }

    // Reboots are events: they open on the poll that sees uptime reset and clear after a while.
    const reboot = open.find((a) => a.type === "DEVICE_REBOOTED");
    if (result.rebooted) {
      const detail = `Uptime restarted${input.uptimeSeconds !== null ? ` (${Math.round(input.uptimeSeconds / 60)} min ago)` : ""}.`;
      if (reboot) {
        const again = await tx.nmsAlarm.update({ where: { id: reboot.id }, data: { lastSeenAt: now, occurrences: { increment: 1 }, detail } });
        await event(tx, again, "REOPENED", now, null, "Restarted again.");
      } else {
        await openOrReopen({ key: "DEVICE_REBOOTED", type: "DEVICE_REBOOTED", interfaceId: null, severity: "WARNING", title: `${input.deviceName} restarted`, detail });
      }
      changed = true;
    } else if (reboot && now.getTime() - reboot.lastSeenAt.getTime() >= thresholds.rebootClearMinutes * 60_000) {
      await tx.nmsAlarm.update({ where: { id: reboot.id }, data: { state: "CLEARED", clearedAt: now } });
      await event(tx, reboot, "CLEARED", now, null, `Cleared automatically after ${thresholds.rebootClearMinutes} min.`);
      changed = true;
    }

    await tx.nmsDevice.update({ where: { id: deviceId }, data: { pendingConditions: result.pending as Prisma.InputJsonObject } });
    return changed;
  }, { timeout: 30_000 });
}

/** Device ids in an active maintenance window (device, its downstream devices, or a site). */
export async function devicesInMaintenance(organizationId: string, now = new Date()) {
  const [windows, devices] = await Promise.all([
    prisma.nmsMaintenanceWindow.findMany({ where: { organizationId, cancelledAt: null, startsAt: { lte: now }, endsAt: { gt: now } } }),
    prisma.nmsDevice.findMany({ where: { organizationId }, select: { id: true, parentId: true, siteAssetId: true } }),
  ]);
  const children = new Map<string, string[]>();
  for (const d of devices) if (d.parentId) children.set(d.parentId, [...(children.get(d.parentId) ?? []), d.id]);
  const ids = new Set<string>();
  for (const w of windows) {
    if (w.siteAssetId) for (const d of devices) if (d.siteAssetId === w.siteAssetId) ids.add(d.id);
    if (w.deviceId) {
      const queue = [w.deviceId];
      const seen = new Set<string>();
      while (queue.length) {
        const id = queue.shift()!;
        if (seen.has(id)) continue;
        seen.add(id);
        ids.add(id);
        if (w.includeDownstream) queue.push(...(children.get(id) ?? []));
      }
    }
  }
  return ids;
}

export const SUPPRESSION_TEXT: Record<string, string> = {
  MAINTENANCE: "In a maintenance window.",
  UPSTREAM_DOWN: "Behind a device that is down.",
};

export async function correlateAlarms(organizationId: string, now = new Date()): Promise<boolean> {
  const [devices, open, maintenance] = await Promise.all([
    prisma.nmsDevice.findMany({ where: { organizationId }, select: { id: true, parentId: true } }),
    prisma.nmsAlarm.findMany({ where: { organizationId, state: OPEN_STATES }, select: { id: true, organizationId: true, deviceId: true, type: true, suppressedReason: true, parentAlarmId: true } }),
    devicesInMaintenance(organizationId, now),
  ]);
  const parentOf = new Map(devices.map((d) => [d.id, d.parentId]));
  const downAlarm = new Map(open.filter((a) => a.type === "DEVICE_DOWN").map((a) => [a.deviceId, a.id]));

  // The furthest upstream device that is down, so everything behind it is filed under one root.
  const rootDownAlarm = (deviceId: string) => {
    let root: string | null = null;
    let cursor = parentOf.get(deviceId) ?? null;
    for (let depth = 0; cursor && depth < 50; depth += 1) {
      const alarm = downAlarm.get(cursor);
      if (alarm && !maintenance.has(cursor)) root = alarm;
      cursor = parentOf.get(cursor) ?? null;
    }
    return root;
  };

  let changed = false;
  for (const alarm of open) {
    let reason: string | null = null;
    let parent: string | null = null;
    if (maintenance.has(alarm.deviceId)) reason = "MAINTENANCE";
    else {
      const root = rootDownAlarm(alarm.deviceId);
      if (root) { reason = "UPSTREAM_DOWN"; parent = root; }
      else if (alarm.type !== "DEVICE_DOWN" && downAlarm.has(alarm.deviceId)) { reason = "UPSTREAM_DOWN"; parent = downAlarm.get(alarm.deviceId)!; }
    }
    if (reason === alarm.suppressedReason && parent === alarm.parentAlarmId) continue;
    await prisma.$transaction(async (tx) => {
      await tx.nmsAlarm.update({ where: { id: alarm.id }, data: { suppressedReason: reason, parentAlarmId: parent } });
      if (alarm.suppressedReason && !reason) await event(tx, alarm, "SURFACED", now);
      else if (reason && reason !== alarm.suppressedReason) await event(tx, alarm, "SUPPRESSED", now, null, SUPPRESSION_TEXT[reason]);
    });
    changed = true;
  }
  return changed;
}

export class AlarmActionError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

/** Acknowledge, clear or comment on an alarm (NOC and administrators). */
export async function alarmAction(input: { organizationId: string; alarmId: string; actorId: string; action: "acknowledge" | "clear" | "note"; note?: string | null }) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const alarm = await tx.nmsAlarm.findFirst({ where: { id: input.alarmId, organizationId: input.organizationId } });
    if (!alarm) throw new AlarmActionError("Alarm not found.", 404);
    const note = input.note?.trim() || null;
    if (input.action === "acknowledge") {
      if (alarm.state !== "OPEN") throw new AlarmActionError(alarm.state === "ACKNOWLEDGED" ? "Already acknowledged." : "This alarm is cleared.");
      await tx.nmsAlarm.update({ where: { id: alarm.id }, data: { state: "ACKNOWLEDGED", acknowledgedAt: now, acknowledgedById: input.actorId } });
      await event(tx, alarm, "ACKNOWLEDGED", now, input.actorId, note);
    } else if (input.action === "clear") {
      if (alarm.state === "CLEARED") throw new AlarmActionError("Already cleared.");
      await tx.nmsAlarm.update({ where: { id: alarm.id }, data: { state: "CLEARED", clearedAt: now, clearedById: input.actorId } });
      await event(tx, alarm, "CLEARED", now, input.actorId, note ?? "Cleared by hand. If the condition is still present it opens again on the next poll.");
    } else {
      if (!note) throw new AlarmActionError("Write a note.", 400);
      await event(tx, alarm, "NOTE", now, input.actorId, note);
    }
    await tx.auditEvent.create({
      data: {
        organizationId: input.organizationId, actorId: input.actorId,
        action: input.action === "acknowledge" ? AUDIT.NMS_ALARM_ACKNOWLEDGED : input.action === "clear" ? AUDIT.NMS_ALARM_CLEARED : AUDIT.NMS_ALARM_NOTE,
        entityType: "NmsAlarm", entityId: alarm.id,
        details: { label: `${alarm.title}${note ? `: ${note}` : ""}`, type: alarm.type, severity: alarm.severity },
      },
    });
    return tx.nmsAlarm.findUniqueOrThrow({ where: { id: alarm.id } });
  });
}
