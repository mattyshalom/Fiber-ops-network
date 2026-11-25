import { outageIntervals, summarize, windowsFor, type Interval } from "@/lib/nms/availability";
import { prisma } from "@/lib/prisma";

/**
 * A device's availability over 24 hours, 7 and 30 days, and its recent outages (docs/p12-noc.md N4),
 * the same way the availability report and the interface page count it: DEVICE_DOWN alarm time,
 * planned maintenance excluded, from when the device was added.
 */
const WINDOWS = [{ key: "day", hours: 24 }, { key: "week", hours: 168 }, { key: "month", hours: 720 }] as const;

export async function deviceAvailability(organizationId: string, deviceId: string, now = new Date()) {
  const device = await prisma.nmsDevice.findFirst({ where: { id: deviceId, organizationId }, select: { id: true, createdAt: true, siteAssetId: true } });
  if (!device) return null;
  const to = now.getTime();
  const longest = to - 720 * 3_600_000;
  const [alarms, windows, devices] = await Promise.all([
    prisma.nmsAlarm.findMany({
      where: { organizationId, deviceId, type: "DEVICE_DOWN", openedAt: { lt: now }, OR: [{ state: { not: "CLEARED" } }, { clearedAt: { gte: new Date(longest) } }] },
      orderBy: { openedAt: "desc" },
      select: { id: true, openedAt: true, clearedAt: true, state: true, detail: true, events: { where: { kind: { in: ["OPENED", "REOPENED", "CLEARED"] } }, select: { kind: true, at: true } } },
    }),
    prisma.nmsMaintenanceWindow.findMany({ where: { organizationId, cancelledAt: null, startsAt: { lt: now }, endsAt: { gt: new Date(longest) } } }),
    prisma.nmsDevice.findMany({ where: { organizationId }, select: { id: true, parentId: true } }),
  ]);
  const maintenance = windowsFor(device, new Map(devices.map((d) => [d.id, d.parentId])), windows);
  const outages: Interval[] = alarms.flatMap((a) => outageIntervals(a.events, longest, to));
  return {
    windows: WINDOWS.map((w) => {
      const from = Math.max(to - w.hours * 3_600_000, device.createdAt.getTime());
      return { key: w.key, hours: w.hours, summary: summarize({ from: Math.min(from, to), to, outages, maintenance }) };
    }),
    // Each down alarm in the last 30 days, newest first; an open one is still going on.
    outages: alarms.slice(0, 20).map((a) => ({ id: a.id, from: a.openedAt, to: a.state === "CLEARED" ? a.clearedAt : null, detail: a.detail,
      minutes: Math.round(((a.state === "CLEARED" && a.clearedAt ? a.clearedAt.getTime() : to) - a.openedAt.getTime()) / 60_000) })),
  };
}
