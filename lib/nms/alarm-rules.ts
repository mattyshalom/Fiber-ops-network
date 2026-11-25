import { z } from "zod";

/**
 * Which alarms should be open for a device after a poll (pure; no I/O).
 * lib/nms/alarms.ts turns the answer into database changes.
 *
 * Sustained conditions (utilisation, errors, CPU, memory, temperature, low
 * light, disk) must last
 * `holdSeconds` before alarming, and clear only below a lower "clear" level
 * (hysteresis), so a value hovering at the limit does not open and close
 * alarms every minute.
 */

export const DEFAULT_THRESHOLDS = {
  /** How long a sustained condition must last before it alarms. */
  holdSeconds: 600,
  utilizationPct: 85,
  utilizationClearPct: 80,
  errorsPerMin: 10,
  /** CPU: average over all processors, or the busiest single processor. */
  cpuAvgPct: 85,
  cpuCorePct: 95,
  cpuClearPct: 75,
  memoryPct: 90,
  memoryClearPct: 85,
  /** Hottest confirmed device sensor (MikroTik: cpu-temperature, board temperatures), °C. */
  temperatureC: 75,
  temperatureClearC: 70,
  /** SFP module temperature, °C (commercial modules are rated to 70 °C). */
  sfpTemperatureC: 70,
  sfpTemperatureClearC: 65,
  /** Received light on an SFP that has light, dBm. */
  rxLowDbm: -18,
  rxLowClearDbm: -17,
  /** Flash / disk in use. */
  diskPct: 90,
  diskClearPct: 85,
  /** Ping bursts (docs/p12-noc.md N1): share of echoes lost, and average round-trip time. */
  lossPct: 10,
  lossClearPct: 2,
  latencyMs: 150,
  latencyClearMs: 100,
  /** Availability reports: devices and ports below this are highlighted (not an alarm). */
  availabilityTargetPct: 99.9,
  /** A reboot alarm clears itself after this long. */
  rebootClearMinutes: 60,
  /** A condition that returns within this time reopens its alarm (and counts as flapping). */
  flapWindowMinutes: 15,
};
export type Thresholds = typeof DEFAULT_THRESHOLDS;

const pct = z.number().min(1).max(100);
export const thresholdsSchema = z.object({
  holdSeconds: z.number().int().min(0).max(3600),
  utilizationPct: pct, utilizationClearPct: pct, errorsPerMin: z.number().min(0).max(1_000_000),
  cpuAvgPct: pct, cpuCorePct: pct, cpuClearPct: pct, memoryPct: pct, memoryClearPct: pct,
  temperatureC: z.number().min(20).max(130), temperatureClearC: z.number().min(20).max(130),
  sfpTemperatureC: z.number().min(20).max(130), sfpTemperatureClearC: z.number().min(20).max(130),
  rxLowDbm: z.number().min(-40).max(5), rxLowClearDbm: z.number().min(-40).max(5),
  diskPct: pct, diskClearPct: pct,
  lossPct: pct, lossClearPct: z.number().min(0).max(100), latencyMs: z.number().min(1).max(10_000), latencyClearMs: z.number().min(1).max(10_000),
  availabilityTargetPct: z.number().min(90).max(100),
  rebootClearMinutes: z.number().int().min(1).max(1440), flapWindowMinutes: z.number().int().min(0).max(1440),
}).partial().strict();

export function resolveThresholds(overrides: unknown): Thresholds {
  const parsed = thresholdsSchema.safeParse(overrides ?? {});
  return { ...DEFAULT_THRESHOLDS, ...(parsed.success ? parsed.data : {}) };
}

export type AlarmType = "DEVICE_DOWN" | "DEVICE_DEGRADED" | "DEVICE_REBOOTED" | "INTERFACE_DOWN" | "HIGH_UTILIZATION" | "INTERFACE_ERRORS" | "HIGH_CPU" | "HIGH_MEMORY" | "HIGH_TEMPERATURE" | "LOW_LIGHT" | "LOW_DISK" | "PON_LOS" | "PON_POWER" | "PACKET_LOSS" | "HIGH_LATENCY";
export type Severity = "CRITICAL" | "MAJOR" | "MINOR" | "WARNING";
export const SEVERITY_RANK: Record<Severity, number> = { CRITICAL: 0, MAJOR: 1, MINOR: 2, WARNING: 3 };

export type DesiredAlarm = { key: string; type: AlarmType; interfaceId: string | null; severity: Severity; title: string; detail: string | null };

export type RuleInterface = {
  id: string; name: string; alias: string | null; adminStatus: string; operStatus: string; previousOperStatus: string | null;
  monitored: boolean; media: string; speedMbps: number | null; inBps: number | null; outBps: number | null;
  inErrorsPerMin: number | null; outErrorsPerMin: number | null;
  /** SFP diagnostics, when the device reports them (MikroTik). */
  optics?: { rxLoss: boolean; rxDbm: number | null; temperatureC: number | null } | null;
};

export type RuleInput = {
  device: {
    name: string; kind: string; state: string; previousState: string;
    /** True when SNMP answered this poll, so interface, CPU and memory values are fresh. */
    snmpAnswered: boolean;
    uptimeSeconds: number | null; previousUptimeSeconds: number | null;
    cpuPct: number | null; cpuMaxPct: number | null; memoryPct: number | null;
    /** Hottest confirmed temperature sensor. */
    temperature?: { name: string; value: number } | null;
    diskPct?: number | null;
    lastError: string | null;
    /** This poll's ping burst, when ping ran (absent: not pinged). */
    ping?: { received: number; lossPct: number; rttMs: number | null } | null;
  };
  interfaces: RuleInterface[];
  /** Keys of alarms open now (state not CLEARED). */
  openKeys: Set<string>;
  /** Previous pending map: key → ISO time the condition started. */
  pending: Record<string, string>;
  now: Date;
  thresholds: Thresholds;
};

export type RuleResult = {
  desired: DesiredAlarm[];
  /** Alarm types this poll had fresh information about; other types are left as they are. */
  evaluated: Set<AlarmType>;
  /** The device rebooted since the last poll. */
  rebooted: boolean;
  pending: Record<string, string>;
};

export const alarmKey = (type: string, interfaceId: string | null) => (interfaceId ? `${type}:${interfaceId}` : type);

const speedText = (mbps: number) => (mbps >= 1000 ? `${mbps / 1000} Gb/s` : `${mbps} Mb/s`);
const portLabel = (i: { name: string; alias: string | null }) => (i.alias ? `${i.name} (${i.alias})` : i.name);

export function evaluateAlarms(input: RuleInput): RuleResult {
  const { device, thresholds: t, now } = input;
  const desired: DesiredAlarm[] = [];
  const evaluated = new Set<AlarmType>(["DEVICE_DOWN", "DEVICE_DEGRADED"]);
  const pending: Record<string, string> = {};
  const holdMs = t.holdSeconds * 1000;

  // A sustained condition alarms once it has lasted holdSeconds; an open alarm
  // stays while the value is above the (lower) clear level.
  const sustained = (key: string, over: boolean, stillAboveClear: boolean) => {
    if (input.openKeys.has(key)) {
      if (stillAboveClear) { pending[key] = input.pending[key] ?? now.toISOString(); return true; }
      return false;
    }
    if (!over) return false;
    const since = input.pending[key] ?? now.toISOString();
    pending[key] = since;
    return now.getTime() - new Date(since).getTime() >= holdMs;
  };

  if (device.state === "DOWN") {
    desired.push({
      key: "DEVICE_DOWN", type: "DEVICE_DOWN", interfaceId: null,
      severity: device.kind === "SWITCH" || device.kind === "OTHER" ? "MAJOR" : "CRITICAL",
      title: `${device.name} is down`, detail: device.lastError,
    });
  }
  if (device.state === "DEGRADED") {
    desired.push({ key: "DEVICE_DEGRADED", type: "DEVICE_DEGRADED", interfaceId: null, severity: "MINOR", title: `${device.name} is degraded`, detail: device.lastError });
  }

  const rebooted = device.snmpAnswered && device.uptimeSeconds !== null && device.previousUptimeSeconds !== null && device.uptimeSeconds < device.previousUptimeSeconds;

  if (device.snmpAnswered) {
    for (const type of ["DEVICE_REBOOTED", "INTERFACE_DOWN", "HIGH_UTILIZATION", "INTERFACE_ERRORS", "HIGH_CPU", "HIGH_MEMORY", "HIGH_TEMPERATURE", "LOW_LIGHT", "LOW_DISK"] as const) evaluated.add(type);

    for (const i of input.interfaces) {
      if (i.media === "VIRTUAL" || i.operStatus === "notPresent") continue;
      const label = portLabel(i);
      // Port down: an enabled port that was up (or already alarming) is now down.
      const downKey = alarmKey("INTERFACE_DOWN", i.id);
      const isDown = i.adminStatus === "up" && (i.operStatus === "down" || i.operStatus === "lowerLayerDown");
      if (isDown && (i.previousOperStatus === "up" || input.openKeys.has(downKey))) {
        const noLight = i.optics?.rxLoss ? "No light received (the SFP reports loss of signal)." : null;
        desired.push({ key: downKey, type: "INTERFACE_DOWN", interfaceId: i.id, severity: i.monitored ? "MAJOR" : "MINOR", title: `${i.name} on ${device.name} is down`, detail: [i.alias, noLight].filter(Boolean).join(" · ") || null });
      }
      // SFP light and temperature: every port with diagnostics, monitored or not.
      if (i.optics && i.operStatus === "up" && !i.optics.rxLoss && i.optics.rxDbm !== null) {
        const key = alarmKey("LOW_LIGHT", i.id);
        if (sustained(key, i.optics.rxDbm <= t.rxLowDbm, i.optics.rxDbm <= t.rxLowClearDbm)) {
          desired.push({ key, type: "LOW_LIGHT", interfaceId: i.id, severity: "MINOR", title: `Low light on ${i.name} on ${device.name}`, detail: `${label}: receiving ${i.optics.rxDbm} dBm (limit ${t.rxLowDbm} dBm). Check the fibre, connectors and the far-end transmitter.` });
        }
      }
      if (i.optics && i.optics.temperatureC !== null) {
        const key = alarmKey("HIGH_TEMPERATURE", i.id);
        if (sustained(key, i.optics.temperatureC >= t.sfpTemperatureC, i.optics.temperatureC >= t.sfpTemperatureClearC)) {
          desired.push({ key, type: "HIGH_TEMPERATURE", interfaceId: i.id, severity: "MINOR", title: `SFP on ${i.name} on ${device.name} is hot`, detail: `${label}: module at ${i.optics.temperatureC} °C (limit ${t.sfpTemperatureC} °C)` });
        }
      }
      if (!i.monitored || i.operStatus !== "up") continue;

      if (i.speedMbps && i.speedMbps > 0) {
        const busiest = Math.max(i.inBps ?? 0, i.outBps ?? 0);
        const util = (busiest / (i.speedMbps * 1_000_000)) * 100;
        const key = alarmKey("HIGH_UTILIZATION", i.id);
        if (sustained(key, util >= t.utilizationPct, util >= t.utilizationClearPct)) {
          const direction = (i.inBps ?? 0) >= (i.outBps ?? 0) ? "in" : "out";
          desired.push({ key, type: "HIGH_UTILIZATION", interfaceId: i.id, severity: "WARNING", title: `${i.name} on ${device.name} is ${Math.round(util)} % full`, detail: `${label}: ${direction} at ${Math.round(util)} % of ${speedText(i.speedMbps)}` });
        }
      }
      const errors = (i.inErrorsPerMin ?? 0) + (i.outErrorsPerMin ?? 0);
      const errorKey = alarmKey("INTERFACE_ERRORS", i.id);
      if (sustained(errorKey, errors >= t.errorsPerMin, errors >= t.errorsPerMin / 2)) {
        desired.push({ key: errorKey, type: "INTERFACE_ERRORS", interfaceId: i.id, severity: "WARNING", title: `Errors on ${i.name} on ${device.name}`, detail: `${label}: ${Math.round(errors)} errors per minute` });
      }
    }

    if (device.cpuPct !== null || device.cpuMaxPct !== null) {
      const avg = device.cpuPct ?? 0;
      const max = device.cpuMaxPct ?? avg;
      const over = avg >= t.cpuAvgPct || max >= t.cpuCorePct;
      const stillHigh = avg >= t.cpuClearPct || max >= t.cpuCorePct - 10;
      if (sustained("HIGH_CPU", over, stillHigh)) {
        const why = avg >= t.cpuAvgPct ? `average ${Math.round(avg)} %` : `busiest processor ${Math.round(max)} % (average ${Math.round(avg)} %)`;
        desired.push({ key: "HIGH_CPU", type: "HIGH_CPU", interfaceId: null, severity: avg >= 95 ? "MAJOR" : "WARNING", title: `High CPU on ${device.name}`, detail: `CPU ${why}` });
      }
    }
    if (device.memoryPct !== null) {
      if (sustained("HIGH_MEMORY", device.memoryPct >= t.memoryPct, device.memoryPct >= t.memoryClearPct)) {
        desired.push({ key: "HIGH_MEMORY", type: "HIGH_MEMORY", interfaceId: null, severity: "WARNING", title: `High memory use on ${device.name}`, detail: `Memory ${Math.round(device.memoryPct)} % in use` });
      }
    }
    if (device.temperature) {
      const { name, value } = device.temperature;
      if (sustained("HIGH_TEMPERATURE", value >= t.temperatureC, value >= t.temperatureClearC)) {
        desired.push({ key: "HIGH_TEMPERATURE", type: "HIGH_TEMPERATURE", interfaceId: null, severity: value >= t.temperatureC + 10 ? "MAJOR" : "MINOR", title: `${device.name} is running hot`, detail: `${name} at ${value} °C (limit ${t.temperatureC} °C). Check cooling and airflow in the rack.` });
      }
    }
    if (device.diskPct !== null && device.diskPct !== undefined) {
      if (sustained("LOW_DISK", device.diskPct >= t.diskPct, device.diskPct >= t.diskClearPct)) {
        desired.push({ key: "LOW_DISK", type: "LOW_DISK", interfaceId: null, severity: "WARNING", title: `Storage nearly full on ${device.name}`, detail: `Flash / disk ${Math.round(device.diskPct)} % in use. Software upgrades need free space.` });
      }
    }
  } else {
    // No fresh SNMP data: keep sustained-condition timers as they were.
    for (const [key, since] of Object.entries(input.pending)) pending[key] = since;
  }

  // Packet loss and latency from the ping burst (docs/p12-noc.md N1). Only while some echoes come
  // back: no replies at all is "device down" (or ICMP blocked), not loss on a working path.
  const p = device.ping;
  if (p && p.received > 0) {
    evaluated.add("PACKET_LOSS"); evaluated.add("HIGH_LATENCY");
    delete pending.PACKET_LOSS; delete pending.HIGH_LATENCY;
    if (sustained("PACKET_LOSS", p.lossPct >= t.lossPct, p.lossPct > t.lossClearPct)) {
      desired.push({ key: "PACKET_LOSS", type: "PACKET_LOSS", interfaceId: null, severity: p.lossPct >= 50 ? "MAJOR" : "MINOR", title: `Packet loss to ${device.name}`, detail: `${Math.round(p.lossPct)} % of pings lost (limit ${t.lossPct} %).` });
    }
    if (p.rttMs !== null && sustained("HIGH_LATENCY", p.rttMs >= t.latencyMs, p.rttMs >= t.latencyClearMs)) {
      desired.push({ key: "HIGH_LATENCY", type: "HIGH_LATENCY", interfaceId: null, severity: "WARNING", title: `High latency to ${device.name}`, detail: `Response time ${Math.round(p.rttMs)} ms (limit ${t.latencyMs} ms).` });
    }
  } else {
    for (const key of ["PACKET_LOSS", "HIGH_LATENCY"]) if (input.pending[key]) pending[key] = input.pending[key];
  }

  return { desired, evaluated, rebooted, pending };
}
