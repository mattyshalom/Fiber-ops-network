import { outageIntervals, overall, summarize, windowsFor, type AvailabilitySummary, type Interval } from "@/lib/nms/availability";
import { rollupTimeZone } from "@/lib/nms/rollups";
import { loadNmsSettings, thresholdsFor } from "@/lib/nms/settings";
import { currentPeriod, periodRange, PERIOD_RE } from "@/lib/kpi/periods";
import { prisma } from "@/lib/prisma";

/** Loads one period's availability for every device and every port that keeps history. */

export type ReportRange = { label: string; from: Date; to: Date; period: string | null; days: number | null };

export function resolveRange(input: { period?: string | null; days?: number | null }, now = new Date(), timeZone = rollupTimeZone()): ReportRange {
  if (input.days) {
    return { label: `Last ${input.days} days`, from: new Date(now.getTime() - input.days * 86_400_000), to: now, period: null, days: input.days };
  }
  const period = input.period && PERIOD_RE.test(input.period) ? input.period : currentPeriod(timeZone, now);
  const { start, end } = periodRange(period, timeZone);
  return { label: period, from: start, to: new Date(Math.min(end.getTime(), now.getTime())), period, days: null };
}

type Row = { id: string; name: string; summary: AvailabilitySummary };
export type DeviceRow = Row & { kind: string; site: string | null; enabled: boolean; monitoredFrom: string };
export type PortRow = Row & { deviceId: string; deviceName: string; alias: string | null };

export async function availabilityReport(organizationId: string, range: ReportRange) {
  const from = range.from.getTime();
  const to = range.to.getTime();
  const [devices, ports, alarms, windows, settings] = await Promise.all([
    prisma.nmsDevice.findMany({ where: { organizationId, createdAt: { lt: range.to } }, select: { id: true, name: true, kind: true, parentId: true, siteAssetId: true, enabled: true, createdAt: true, siteAsset: { select: { name: true } } }, orderBy: { name: "asc" } }),
    prisma.nmsInterface.findMany({ where: { organizationId, monitored: true }, select: { id: true, name: true, alias: true, deviceId: true } }),
    // Every down alarm that overlaps the period, with its timeline.
    prisma.nmsAlarm.findMany({
      where: { organizationId, type: { in: ["DEVICE_DOWN", "INTERFACE_DOWN"] }, openedAt: { lt: range.to }, OR: [{ state: { not: "CLEARED" } }, { clearedAt: { gte: range.from } }] },
      select: { type: true, deviceId: true, interfaceId: true, events: { where: { kind: { in: ["OPENED", "REOPENED", "CLEARED"] } }, select: { kind: true, at: true } } },
    }),
    prisma.nmsMaintenanceWindow.findMany({ where: { organizationId, cancelledAt: null, startsAt: { lt: range.to }, endsAt: { gt: range.from } } }),
    loadNmsSettings(organizationId),
  ]);
  const parentOf = new Map(devices.map((d) => [d.id, d.parentId]));
  const outagesBy = new Map<string, Interval[]>();
  for (const a of alarms) {
    const key = a.type === "DEVICE_DOWN" ? `d:${a.deviceId}` : `i:${a.interfaceId}`;
    outagesBy.set(key, [...(outagesBy.get(key) ?? []), ...outageIntervals(a.events, from, to)]);
  }

  const deviceRows: DeviceRow[] = [];
  const maintenanceBy = new Map<string, Interval[]>();
  for (const d of devices) {
    const start = Math.max(from, d.createdAt.getTime());
    if (start >= to) continue;
    const maintenance = windowsFor(d, parentOf, windows);
    maintenanceBy.set(d.id, maintenance);
    deviceRows.push({
      id: d.id, name: d.name, kind: d.kind, site: d.siteAsset?.name ?? null, enabled: d.enabled, monitoredFrom: new Date(start).toISOString(),
      summary: summarize({ from: start, to, outages: outagesBy.get(`d:${d.id}`) ?? [], maintenance }),
    });
  }
  const deviceById = new Map(deviceRows.map((d) => [d.id, d]));
  const portRows: PortRow[] = [];
  for (const p of ports) {
    const device = deviceById.get(p.deviceId);
    if (!device) continue;
    // A port is also unavailable while its whole device is down.
    const outages = [...(outagesBy.get(`i:${p.id}`) ?? []), ...(outagesBy.get(`d:${p.deviceId}`) ?? [])];
    portRows.push({ id: p.id, name: p.name, alias: p.alias, deviceId: p.deviceId, deviceName: device.name, summary: summarize({ from: new Date(device.monitoredFrom).getTime(), to, outages, maintenance: maintenanceBy.get(p.deviceId) ?? [] }) });
  }
  const byAvailability = (a: Row, b: Row) => (a.summary.availabilityPct ?? 100) - (b.summary.availabilityPct ?? 100) || a.name.localeCompare(b.name);
  return {
    range: { label: range.label, from: range.from.toISOString(), to: range.to.toISOString(), period: range.period, days: range.days },
    targetPct: thresholdsFor(settings).availabilityTargetPct,
    overall: overall(deviceRows.map((d) => d.summary)),
    devices: deviceRows.sort(byAvailability),
    ports: portRows.sort((a, b) => byAvailability(a, b) || a.deviceName.localeCompare(b.deviceName)),
  };
}
