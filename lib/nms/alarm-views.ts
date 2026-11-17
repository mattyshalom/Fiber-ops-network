import type { Prisma } from "@prisma/client";

/** What the screens and the alert watcher see of an alarm. */
export const alarmSelect = {
  id: true, type: true, severity: true, state: true, title: true, detail: true, openedAt: true, lastSeenAt: true,
  occurrences: true, acknowledgedAt: true, clearedAt: true, suppressedReason: true, parentAlarmId: true,
  deviceId: true, interfaceId: true,
  device: { select: { id: true, name: true, kind: true } },
  interface: { select: { id: true, name: true, alias: true } },
  acknowledgedBy: { select: { id: true, displayName: true } },
  clearedBy: { select: { id: true, displayName: true } },
  _count: { select: { childAlarms: { where: { state: { not: "CLEARED" } } } } },
} satisfies Prisma.NmsAlarmSelect;

export const SEVERITY_ORDER = { CRITICAL: 0, MAJOR: 1, MINOR: 2, WARNING: 3 } as const;
