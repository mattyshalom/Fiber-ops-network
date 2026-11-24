import { outageIntervals, summarize, windowsFor, type AvailabilitySummary, type Interval } from "@/lib/nms/availability";
import { computeBandwidth } from "@/lib/nms/bandwidth";
import { loadTrafficBuckets, sourceFor } from "@/lib/nms/buckets";
import { prisma } from "@/lib/prisma";

/**
 * One interface's page (docs/p7-nms.md §24): availability over 24 hours, 7 and 30
 * days, traffic figures over the chosen range, and its recent alarm history.
 * Live values (rates, status, light) come with the device itself.
 *
 * Availability: the port counts as down while a port-down alarm is open for it
 * or its whole device is down; planned maintenance is excluded, as in the
 * availability report (§18). Monitoring starts when the device was added.
 */

const WINDOWS = [{ key: "day", hours: 24 }, { key: "week", hours: 168 }, { key: "month", hours: 720 }] as const;
const EVENT_TYPES = ["INTERFACE_DOWN", "LOW_LIGHT", "HIGH_UTILIZATION", "INTERFACE_ERRORS", "HIGH_TEMPERATURE", "PON_LOS", "PON_POWER"];

export type InterfaceSummary = {
  availability: Array<{ key: string; hours: number; summary: AvailabilitySummary }>;
  traffic: null | {
    hours: number; source: string;
    avgInBps: number | null; avgOutBps: number | null; p95InBps: number | null; p95OutBps: number | null;
    peakInBps: number | null; peakOutBps: number | null; p95Pct: number | null; peakPct: number | null;
    bytesIn: number; bytesOut: number;
  };
  events: Array<{ at: string; kind: string; type: string; severity: string; title: string; detail: string | null }>;
};

export async function interfaceSummary(organizationId: string, interfaceId: string, hours: number, now = new Date()): Promise<InterfaceSummary | null> {
  const port = await prisma.nmsInterface.findFirst({
    where: { id: interfaceId, organizationId },
    select: { id: true, name: true, alias: true, speedMbps: true, monitored: true, countsInTotal: true, deviceId: true,
      device: { select: { id: true, name: true, createdAt: true, siteAssetId: true, pollIntervalSec: true } } },
  });
  if (!port) return null;
  const to = now.getTime();
  const longest = to - WINDOWS[WINDOWS.length - 1].hours * 3_600_000;

  const [alarms, windows, devices, events] = await Promise.all([
    prisma.nmsAlarm.findMany({
      where: {
        organizationId, openedAt: { lt: now }, OR: [{ state: { not: "CLEARED" } }, { clearedAt: { gte: new Date(longest) } }],
        AND: [{ OR: [{ type: "INTERFACE_DOWN", interfaceId }, { type: "DEVICE_DOWN", deviceId: port.deviceId }] }],
      },
      select: { events: { where: { kind: { in: ["OPENED", "REOPENED", "CLEARED"] } }, select: { kind: true, at: true } } },
    }),
    prisma.nmsMaintenanceWindow.findMany({ where: { organizationId, cancelledAt: null, startsAt: { lt: now }, endsAt: { gt: new Date(longest) } } }),
    prisma.nmsDevice.findMany({ where: { organizationId }, select: { id: true, parentId: true } }),
    prisma.nmsAlarmEvent.findMany({
      where: { organizationId, kind: { in: ["OPENED", "REOPENED", "CLEARED"] }, alarm: { interfaceId, type: { in: EVENT_TYPES } } },
      select: { at: true, kind: true, alarm: { select: { type: true, severity: true, title: true, detail: true } } },
      orderBy: { at: "desc" }, take: 20,
    }),
  ]);

  const parentOf = new Map(devices.map((d) => [d.id, d.parentId]));
  const maintenance = windowsFor(port.device, parentOf, windows);
  const outages: Interval[] = alarms.flatMap((a) => outageIntervals(a.events, longest, to));
  const availability = WINDOWS.map((w) => {
    const from = Math.max(to - w.hours * 3_600_000, port.device.createdAt.getTime());
    return { key: w.key, hours: w.hours, summary: summarize({ from: Math.min(from, to), to, outages, maintenance }) };
  });

  let traffic: InterfaceSummary["traffic"] = null;
  if (port.monitored && port.speedMbps) {
    const from = new Date(to - hours * 3_600_000);
    const { source, bucketSeconds } = sourceFor(hours, from, now);
    const rows = await loadTrafficBuckets([port.id], from, now, source, bucketSeconds);
    const [bw] = computeBandwidth(
      [{ id: port.id, deviceId: port.deviceId, deviceName: port.device.name, name: port.name, alias: port.alias, speedMbps: port.speedMbps, countsInTotal: port.countsInTotal, pollIntervalSec: port.device.pollIntervalSec }],
      rows, { from, to: now, bucketSeconds, columns: 1 },
    ).ports;
    const peak = (values: Array<number | null>) => { const v = values.filter((x): x is number => x !== null); return v.length ? Math.max(...v) : null; };
    traffic = {
      hours, source,
      avgInBps: bw.avgInBps, avgOutBps: bw.avgOutBps, p95InBps: bw.p95InBps, p95OutBps: bw.p95OutBps,
      peakInBps: peak(rows.map((r) => r.maxInBps ?? r.inBps)), peakOutBps: peak(rows.map((r) => r.maxOutBps ?? r.outBps)),
      p95Pct: bw.p95Pct, peakPct: bw.peakPct, bytesIn: bw.bytesIn, bytesOut: bw.bytesOut,
    };
  }

  return {
    availability, traffic,
    events: events.map((e) => ({ at: e.at.toISOString(), kind: e.kind, type: e.alarm.type, severity: e.alarm.severity, title: e.alarm.title, detail: e.alarm.detail })),
  };
}
