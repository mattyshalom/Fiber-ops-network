import { Prisma } from "@prisma/client";
import { isSessionInterface, unusedSessionInterfaces } from "@/lib/nms/session-interfaces";
import { decryptCredentials } from "@/lib/nms/credentials";
import { alarmKey, evaluateAlarms } from "@/lib/nms/alarm-rules";
import { correlateAlarms, syncDeviceAlarms } from "@/lib/nms/alarms";
import { publish } from "@/lib/nms/live";
import { classifyMedia } from "@/lib/nms/media";
import { hottest, matchOptics } from "@/lib/nms/mikrotik";
import { isAllowedAddress } from "@/lib/nms/net";
import { ping as systemPing, type PingResult } from "@/lib/nms/ping";
import { readNmsSettings, thresholdsFor } from "@/lib/nms/settings";
import { readDevice as snmpReadDevice, type SnmpReading, type SnmpTarget } from "@/lib/nms/snmp";
import { ifStatusName, interfaceRates, nextDeviceState, nextPollDelaySec, type CounterSnapshot, type DeviceState } from "@/lib/nms/state";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";

/**
 * Polls devices and records the result: device state, interface state and
 * rates, and samples for graphs. Used by scripts/nms-poller.ts (every due
 * device) and by the "poll now" API (one device).
 */

export type PollDeps = {
  ping: (address: string) => Promise<PingResult>;
  readDevice: (target: SnmpTarget) => Promise<SnmpReading>;
  now: () => Date;
};

export const defaultPollDeps: PollDeps = { ping: (address) => systemPing(address), readDevice: snmpReadDevice, now: () => new Date() };

export type PollOutcome = {
  deviceId: string;
  name: string;
  skipped?: "DISABLED" | "NOT_ALLOWED" | "NOT_FOUND";
  previous?: DeviceState;
  state?: DeviceState;
  changed?: boolean;
  rttMs?: number | null;
  interfaces?: number;
  error?: string | null;
  organizationId?: string;
  /** Alarms were opened, reopened or cleared by this poll. */
  alarmsChanged?: boolean;
};

/** Claimed devices are pushed this far ahead so a second poller copy skips them. */
const CLAIM_LEASE_MS = 5 * 60_000;

export async function pollDevice(deviceId: string, deps: PollDeps = defaultPollDeps): Promise<PollOutcome> {
  const device = await prisma.nmsDevice.findUnique({
    where: { id: deviceId },
    include: {
      organization: { select: { settings: true } },
      interfaces: { select: { id: true, ifIndex: true, name: true, alias: true, monitored: true, counters: true, operStatus: true } },
      alarms: { where: { state: { not: "CLEARED" } }, select: { type: true, interfaceId: true } },
    },
  });
  if (!device) return { deviceId, name: "", skipped: "NOT_FOUND" };
  const now = deps.now();
  if (!device.enabled) return { deviceId, name: device.name, skipped: "DISABLED" };

  const nmsSettings = readNmsSettings(device.organization.settings);
  const { allowedNetworks } = nmsSettings;
  if (!isAllowedAddress(device.managementIp, allowedNetworks)) {
    const error = "Not polled: the address is outside the organization's allowed management networks.";
    await prisma.nmsDevice.update({ where: { id: device.id }, data: { lastError: error, nextPollAt: new Date(now.getTime() + device.pollIntervalSec * 1000) } });
    return { deviceId, name: device.name, skipped: "NOT_ALLOWED", error };
  }

  let snmpError: string | null = null;
  const snmpConfigured = device.snmpVersion !== null && device.snmpCredentials !== null;
  const [pingResult, reading] = await Promise.all([
    device.pingEnabled ? deps.ping(device.managementIp) : Promise.resolve(null),
    snmpConfigured
      ? (async () => {
          try {
            const credentials = decryptCredentials(device.snmpCredentials!);
            return await deps.readDevice({ address: device.managementIp, port: device.snmpPort, credentials });
          } catch (error) {
            snmpError = error instanceof Error && /timed out/i.test(error.message)
              ? "SNMP request timed out."
              : `SNMP failed: ${error instanceof Error ? error.message : "unknown error"}`;
            return null;
          }
        })()
      : Promise.resolve(null),
  ]);

  const previous = device.state as DeviceState;
  const decision = nextDeviceState({
    snmpConfigured,
    pingEnabled: device.pingEnabled,
    pingOk: pingResult ? pingResult.ok : null,
    snmpOk: snmpConfigured ? reading !== null : null,
    previous: previous === "PAUSED" ? "UNKNOWN" : previous,
    failureCount: device.failureCount,
  });
  const answered = (pingResult?.ok ?? false) || reading !== null;
  const changed = decision.state !== previous;
  const lastError = decision.state === "UP" ? null : decision.reason && snmpError ? `${decision.reason} ${snmpError}` : decision.reason ?? snmpError;

  const samples: Prisma.NmsSampleCreateManyInput[] = [];
  if (pingResult?.ok && pingResult.rttMs !== null) {
    samples.push({ organizationId: device.organizationId, deviceId: device.id, metric: "rttMs", value: pingResult.rttMs, at: now });
  }
  // Loss is recorded whenever a burst was sent, including 100 % (the history shows the outage);
  // jitter only when at least two replies came back.
  if (pingResult?.lossPct !== undefined) samples.push({ organizationId: device.organizationId, deviceId: device.id, metric: "lossPct", value: pingResult.lossPct, at: now });
  if (pingResult?.jitterMs !== undefined && pingResult.jitterMs !== null) samples.push({ organizationId: device.organizationId, deviceId: device.id, metric: "jitterMs", value: pingResult.jitterMs, at: now });
  for (const metric of ["cpuPct", "memoryPct", "diskPct"] as const) {
    const value = reading?.[metric];
    if (value !== null && value !== undefined) samples.push({ organizationId: device.organizationId, deviceId: device.id, metric, value, at: now });
  }
  const hot = hottest(reading?.sensors);
  if (hot) samples.push({ organizationId: device.organizationId, deviceId: device.id, metric: "temperatureC", value: hot.value, at: now });
  const opticsByIfIndex = reading ? matchOptics(reading.interfaces, reading.optics) : new Map();

  await prisma.$transaction(async (tx) => {
    await tx.nmsDevice.update({
      where: { id: device.id },
      data: {
        state: decision.state,
        ...(changed ? { stateSince: now } : {}),
        failureCount: decision.failureCount,
        lastPolledAt: now,
        nextPollAt: new Date(now.getTime() + nextPollDelaySec(device.pollIntervalSec, decision.failureCount) * 1000),
        ...(answered ? { lastSeenAt: now } : {}),
        lastRttMs: pingResult?.ok ? pingResult.rttMs : null,
        lastLossPct: pingResult?.lossPct ?? null,
        lastJitterMs: pingResult?.jitterMs ?? null,
        lastError,
        ...(reading ? { sysName: reading.sysName, sysDescr: reading.sysDescr, sysObjectId: reading.sysObjectId, uptimeSeconds: reading.uptimeSeconds, cpuPct: reading.cpuPct, cpuMaxPct: reading.cpuMaxPct, memoryPct: reading.memoryPct, diskPct: reading.diskPct, sensors: (reading.sensors ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull, storage: (reading.disks.length ? reading.disks : Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull } : {}),
      },
    });
    if (!reading) return;

    const known = new Map(device.interfaces.map((row) => [row.ifIndex, row]));
    const seen = new Set<number>();
    for (const item of reading.interfaces) {
      // Customer sessions (<pppoe-…> and similar) are not ports: not stored, not polled.
      if (isSessionInterface(item.name) && !known.get(item.ifIndex)?.monitored) continue;
      seen.add(item.ifIndex);
      const existing = known.get(item.ifIndex);
      const snapshot: CounterSnapshot = { at: now.getTime(), uptime: reading.uptimeSeconds, in: item.in, out: item.out, inErr: item.inErr, outErr: item.outErr, bits: item.bits };
      const rates = interfaceRates((existing?.counters as CounterSnapshot | null) ?? null, snapshot);
      // ifLastChange is sysUpTime (hundredths of a second) at the change; 0 means before the agent started.
      const lastChangeAt = item.lastChange !== null && reading.uptimeTicks !== null && item.lastChange <= reading.uptimeTicks
        ? new Date(now.getTime() - (reading.uptimeTicks - item.lastChange) * 10)
        : null;
      // Without this poll's ifXTable answer keep the known name and alias (no flip to ifDescr, no wiped descriptions).
      const keep = !!existing && item.fromIfX === false;
      const portName = keep ? existing!.name : item.name;
      const medium = classifyMedia({ ifType: item.ifType, name: portName, mauTypeOid: item.mauTypeOid });
      const optics = opticsByIfIndex.get(item.ifIndex) ?? null;
      const data = {
        media: medium.media,
        mediaSource: medium.source,
        mediaDetail: medium.detail,
        name: portName,
        alias: keep ? existing!.alias : item.alias,
        ifType: item.ifType,
        speedMbps: item.speedMbps,
        adminStatus: ifStatusName(item.adminStatus),
        operStatus: ifStatusName(item.operStatus),
        lastChangeAt,
        ...rates,
        counters: snapshot as unknown as Prisma.InputJsonObject,
        optics: optics ? (optics as unknown as Prisma.InputJsonObject) : Prisma.DbNull,
      };
      if (existing) {
        await tx.nmsInterface.update({ where: { id: existing.id }, data });
        // Light levels are kept for every port with diagnostics (a handful of uplinks), monitored or not.
        if (optics) {
          for (const [metric, value] of [["rxDbm", optics.rxDbm], ["txDbm", optics.txDbm], ["sfpTemperatureC", optics.temperatureC]] as const) {
            if (value !== null) samples.push({ organizationId: device.organizationId, deviceId: device.id, interfaceId: existing.id, metric, value, at: now });
          }
        }
        if (existing.monitored) {
          for (const metric of ["inBps", "outBps", "inErrorsPerMin", "outErrorsPerMin"] as const) {
            const value = rates[metric];
            if (value !== null) samples.push({ organizationId: device.organizationId, deviceId: device.id, interfaceId: existing.id, metric, value, at: now });
          }
        }
      } else {
        await tx.nmsInterface.create({ data: { organizationId: device.organizationId, deviceId: device.id, ifIndex: item.ifIndex, ...data } });
      }
    }
    // Interfaces no longer in the device's table (removed line card, deleted VLAN interface).
    const gone = device.interfaces.filter((row) => !seen.has(row.ifIndex) && row.operStatus !== "notPresent" && !isSessionInterface(row.name)).map((row) => row.id);
    // Session interfaces stored before they were skipped: remove the unused ones.
    await tx.nmsInterface.deleteMany({ where: { deviceId: device.id, ...unusedSessionInterfaces } });
    if (gone.length) {
      await tx.nmsInterface.updateMany({ where: { id: { in: gone } }, data: { operStatus: "notPresent", inBps: null, outBps: null, inErrorsPerMin: null, outErrorsPerMin: null } });
    }
  }, { timeout: 30_000, maxWait: 15_000 }); // maxWait: queue for a connection when the database is busy (default 2 s)
  if (samples.length) await prisma.nmsSample.createMany({ data: samples });

  // Alarms: compare this poll with the previous one.
  const fresh = await prisma.nmsInterface.findMany({
    where: { deviceId: device.id },
    select: { id: true, name: true, alias: true, adminStatus: true, operStatus: true, monitored: true, media: true, mediaOverride: true, speedMbps: true, inBps: true, outBps: true, inErrorsPerMin: true, outErrorsPerMin: true, optics: true },
  });
  const previousOper = new Map(device.interfaces.map((i) => [i.id, i.operStatus]));
  const thresholds = thresholdsFor(nmsSettings);
  const result = evaluateAlarms({
    device: {
      name: device.name, kind: device.kind, state: decision.state, previousState: previous, snmpAnswered: reading !== null,
      uptimeSeconds: reading?.uptimeSeconds ?? null, previousUptimeSeconds: device.uptimeSeconds,
      cpuPct: reading?.cpuPct ?? null, cpuMaxPct: reading?.cpuMaxPct ?? null, memoryPct: reading?.memoryPct ?? null,
      temperature: hot ? { name: hot.name, value: hot.value } : null, diskPct: reading?.diskPct ?? null, lastError,
      ping: pingResult && pingResult.lossPct !== undefined ? { received: pingResult.received ?? (pingResult.ok ? 1 : 0), lossPct: pingResult.lossPct, rttMs: pingResult.rttMs } : null,
    },
    interfaces: fresh.map((i) => ({ ...i, media: i.mediaOverride ?? i.media, previousOperStatus: previousOper.get(i.id) ?? null, optics: reading ? (i.optics as { rxLoss: boolean; rxDbm: number | null; temperatureC: number | null } | null) : null })),
    openKeys: new Set(device.alarms.map((a) => alarmKey(a.type, a.interfaceId))),
    pending: (device.pendingConditions as Record<string, string> | null) ?? {},
    now,
    thresholds,
  });
  const alarmsChanged = await syncDeviceAlarms({ organizationId: device.organizationId, deviceId: device.id, deviceName: device.name, uptimeSeconds: reading?.uptimeSeconds ?? null, result, thresholds, now });

  return { deviceId, name: device.name, organizationId: device.organizationId, previous, state: decision.state, changed, rttMs: pingResult?.rttMs ?? null, interfaces: reading?.interfaces.length ?? 0, error: lastError, alarmsChanged };
}

/** Runs `worker` over `items` with at most `limit` at a time. */
async function mapLimit<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  }));
  return results;
}

/**
 * Polls every enabled device that is due. Each device is claimed first (its
 * next poll time pushed ahead), so two poller copies never poll the same device.
 */
export async function runPollCycle(options: { deps?: PollDeps; concurrency?: number; batch?: number; organizationId?: string } = {}) {
  const deps = options.deps ?? defaultPollDeps;
  const now = deps.now();
  const due = await prisma.nmsDevice.findMany({
    where: { enabled: true, nextPollAt: { lte: now }, organization: moduleWhere("monitoring"), ...(options.organizationId ? { organizationId: options.organizationId } : {}) },
    select: { id: true, nextPollAt: true },
    orderBy: { nextPollAt: "asc" },
    take: options.batch ?? 500,
  });
  const claimed: string[] = [];
  for (const device of due) {
    const { count } = await prisma.nmsDevice.updateMany({ where: { id: device.id, nextPollAt: device.nextPollAt }, data: { nextPollAt: new Date(now.getTime() + CLAIM_LEASE_MS) } });
    if (count) claimed.push(device.id);
  }
  const outcomes = await mapLimit(claimed, options.concurrency ?? 16, (id) =>
    pollDevice(id, deps).catch(async (error): Promise<PollOutcome> => {
      const message = error instanceof Error ? error.message : "Poll failed.";
      // Try again at the device's normal interval, not when the 5-minute claim lease runs out:
      // a passing database hiccup must not leave a 5-minute hole in its traffic graphs.
      try {
        const device = await prisma.nmsDevice.findUnique({ where: { id }, select: { pollIntervalSec: true } });
        if (device) await prisma.nmsDevice.update({ where: { id }, data: { nextPollAt: new Date(deps.now().getTime() + device.pollIntervalSec * 1000), lastError: message.slice(0, 500) } });
      } catch { /* the lease still brings it back within 5 minutes */ }
      return { deviceId: id, name: "", error: message };
    }),
  );
  await afterPolls(outcomes, deps.now());
  return outcomes;
}

/**
 * After polling: file alarms under root causes and maintenance windows, then
 * wake up the browsers of every organization where something changed.
 * Organizations with an active maintenance window are re-checked every cycle,
 * so alarms surface as soon as a window ends.
 */
export async function afterPolls(outcomes: PollOutcome[], now = new Date()) {
  const polledOrgs = new Set(outcomes.map((o) => o.organizationId).filter((o): o is string => !!o));
  const windowOrgs = await prisma.nmsMaintenanceWindow.findMany({
    where: { cancelledAt: null, endsAt: { gt: new Date(now.getTime() - 10 * 60_000) }, startsAt: { lte: now } },
    select: { organizationId: true }, distinct: ["organizationId"],
  });
  const alarmOrgs = new Set(outcomes.filter((o) => o.alarmsChanged).map((o) => o.organizationId!));
  const stateOrgs = new Set(outcomes.filter((o) => o.changed).map((o) => o.organizationId!));
  for (const organizationId of new Set([...polledOrgs, ...windowOrgs.map((w) => w.organizationId)])) {
    if (await correlateAlarms(organizationId, now)) alarmOrgs.add(organizationId);
  }
  if (alarmOrgs.size) await publish(alarmOrgs, "alarm");
  const onlyState = [...stateOrgs].filter((o) => !alarmOrgs.has(o));
  if (onlyState.length) await publish(onlyState, "state");
}

/** Deletes graph samples older than the retention period. */
export async function pruneSamples(retentionHours: number, now = new Date()) {
  const { count } = await prisma.nmsSample.deleteMany({ where: { at: { lt: new Date(now.getTime() - retentionHours * 3_600_000) } } });
  return count;
}
