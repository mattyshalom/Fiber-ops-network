import { ping as systemPing, type PingResult } from "@/lib/nms/ping";
import { prisma } from "@/lib/prisma";

/**
 * Is the monitoring server itself off the management network (2026-12-02)? When the computer
 * running the poller leaves the network (a laptop taken home, a dropped VPN or link), every device
 * stops answering at once. Polling on would mark them all DOWN and open an alarm for each, although
 * nothing on the network changed. So the poller pings the monitored devices every few seconds: when
 * none of them answers on PROBES_TO_ISOLATE checks in a row, it pauses every reading (devices keep
 * their last state, no alarms) and records the time; the moment any device answers, it resumes.
 *
 * Only devices with ping on take part; with none, the check is off and polling never pauses.
 * A real outage that takes down every device at once also pauses readings: the monitoring page then
 * says so in a banner, rather than raising one alarm per device.
 */

export const PROBE_EVERY_MS = 10_000;
export const PROBES_TO_ISOLATE = 2;
const STATE_KEY = "nms.poller.isolatedSince";

export type IsolationState = { isolated: boolean; misses: number; since: Date | null };
export const START: IsolationState = { isolated: false, misses: 0, since: null };

/** The next state after one check: `targets` devices pinged, `replies` answered. */
export function nextIsolation(prev: IsolationState, targets: number, replies: number, now: Date): IsolationState {
  if (targets === 0 || replies > 0) return START;
  const misses = prev.misses + 1;
  if (prev.isolated) return { ...prev, misses };
  return misses >= PROBES_TO_ISOLATE ? { isolated: true, misses, since: now } : { isolated: false, misses, since: null };
}

/** Pings every enabled, ping-on device of an active organization (one echo each, at the same time). */
export async function probeManagementNetwork(ping: (ip: string) => Promise<PingResult> = (ip) => systemPing(ip, 1500, 1)) {
  const devices = await prisma.nmsDevice.findMany({
    where: { enabled: true, pingEnabled: true, organization: { suspendedAt: null } },
    select: { managementIp: true },
  });
  const ips = [...new Set(devices.map((d) => d.managementIp))];
  // Stop at the first reply: one answer is enough to know the network is there.
  const replies = ips.length ? await Promise.any(ips.map((ip) => ping(ip).then((r) => (r.ok ? 1 : Promise.reject(new Error("no reply")))))).catch(() => 0) : 0;
  return { targets: ips.length, replies };
}

/** Recorded for the monitoring pages: when readings were paused, or nothing. */
export async function saveIsolation(state: IsolationState) {
  const value = state.isolated && state.since ? state.since.toISOString() : "";
  await prisma.nmsWorkerState.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value }, update: { value } });
}

/**
 * Since when the poller has been off the management network, or null when it is not. While paused
 * the poller rewrites the record at every check, so an old one (poller stopped) does not count.
 */
export async function pollerIsolatedSince(now = new Date()): Promise<Date | null> {
  const row = await prisma.nmsWorkerState.findUnique({ where: { key: STATE_KEY } });
  if (!row?.value || now.getTime() - row.updatedAt.getTime() > 6 * PROBE_EVERY_MS) return null;
  return new Date(row.value);
}
