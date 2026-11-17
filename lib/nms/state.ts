/**
 * Pure rules for device state and interface rates (no I/O, unit-tested).
 */

export type DeviceState = "UNKNOWN" | "UP" | "DEGRADED" | "DOWN" | "PAUSED";

/** Failed polls in a row before a device is reported DOWN or DEGRADED. */
export const FAILURES_TO_CONFIRM = 2;

export type ReachabilityInput = {
  snmpConfigured: boolean;
  pingEnabled: boolean;
  pingOk: boolean | null; // null = not tried
  snmpOk: boolean | null;
  previous: DeviceState;
  failureCount: number;
};

/**
 * - SNMP answers                       → UP
 * - no SNMP configured, ping answers   → UP
 * - SNMP configured but silent, ping answers → DEGRADED ("answers ping, not SNMP")
 * - nothing answers                    → DOWN
 * A failure is only reported after FAILURES_TO_CONFIRM polls in a row, so one
 * lost packet does not page anyone; until then the previous state is kept.
 */
export function nextDeviceState(input: ReachabilityInput): { state: DeviceState; failureCount: number; reason: string | null } {
  const healthy = input.snmpConfigured ? input.snmpOk === true : input.pingOk === true;
  if (healthy) return { state: "UP", failureCount: 0, reason: null };
  const failureCount = input.failureCount + 1;
  const answersPing = input.pingEnabled && input.pingOk === true;
  const candidate: DeviceState = input.snmpConfigured && answersPing ? "DEGRADED" : "DOWN";
  const reason = candidate === "DEGRADED"
    ? "Answers ping but not SNMP (check the SNMP service, credentials and access lists)."
    : input.snmpConfigured
      ? input.pingEnabled ? "No reply to ping or SNMP." : "No reply to SNMP."
      : "No reply to ping.";
  if (failureCount < FAILURES_TO_CONFIRM) return { state: input.previous, failureCount, reason };
  return { state: candidate, failureCount, reason };
}

/** After a failure, check again sooner to confirm or clear it quickly. */
export function nextPollDelaySec(pollIntervalSec: number, failureCount: number) {
  return failureCount > 0 && failureCount < FAILURES_TO_CONFIRM ? Math.min(pollIntervalSec, 20) : pollIntervalSec;
}

export type CounterSnapshot = { at: number; uptime: number | null; in?: string; out?: string; inErr?: string; outErr?: string; bits?: 32 | 64 };

/**
 * Rate per second between two counter readings. Counters wrap at 2^32 or 2^64;
 * if the device rebooted in between (uptime went backwards) or no time passed,
 * there is no rate.
 */
export function counterRate(previous: string | undefined, current: string | undefined, seconds: number, bits: 32 | 64, rebooted: boolean): number | null {
  if (previous === undefined || current === undefined || seconds <= 0 || rebooted) return null;
  const before = BigInt(previous);
  const after = BigInt(current);
  const modulus = BigInt(2) ** BigInt(bits);
  const delta = after >= before ? after - before : after + modulus - before;
  // A wrap that implies an impossible jump is more likely a counter reset.
  if (after < before && delta > modulus / BigInt(2)) return null;
  return Number(delta) / seconds;
}

export type InterfaceRates = { inBps: number | null; outBps: number | null; inErrorsPerMin: number | null; outErrorsPerMin: number | null };

export function interfaceRates(previous: CounterSnapshot | null, current: CounterSnapshot): InterfaceRates {
  if (!previous) return { inBps: null, outBps: null, inErrorsPerMin: null, outErrorsPerMin: null };
  const seconds = (current.at - previous.at) / 1000;
  const rebooted = previous.uptime !== null && current.uptime !== null && current.uptime < previous.uptime;
  const bits = current.bits ?? 64;
  const sameWidth = (previous.bits ?? 64) === bits;
  const octets = (a?: string, b?: string) => {
    const rate = sameWidth ? counterRate(a, b, seconds, bits, rebooted) : null;
    return rate === null ? null : rate * 8;
  };
  const perMinute = (a?: string, b?: string) => {
    const rate = counterRate(a, b, seconds, 32, rebooted);
    return rate === null ? null : rate * 60;
  };
  return {
    inBps: octets(previous.in, current.in),
    outBps: octets(previous.out, current.out),
    inErrorsPerMin: perMinute(previous.inErr, current.inErr),
    outErrorsPerMin: perMinute(previous.outErr, current.outErr),
  };
}

/** IF-MIB ifAdminStatus / ifOperStatus values. */
const IF_STATUS: Record<number, string> = { 1: "up", 2: "down", 3: "testing", 4: "unknown", 5: "dormant", 6: "notPresent", 7: "lowerLayerDown" };
export function ifStatusName(value: unknown) {
  return typeof value === "number" ? IF_STATUS[value] ?? "unknown" : "unknown";
}
