/**
 * Availability (pure; unit-tested). docs/p7-nms.md §18.
 *
 * Outages come from the timeline of DEVICE_DOWN / INTERFACE_DOWN alarms
 * (OPENED / REOPENED start an outage, CLEARED ends it), so a flapping alarm that
 * reopens counts each time it was down. Time inside a maintenance window that
 * covers the device is "planned" and kept apart from unplanned downtime.
 *
 * A device is reported down after two missed polls, so each outage starts about
 * one poll interval later than the real failure: availability is very slightly
 * optimistic (about a minute per outage at the default 60 s interval).
 */

export type Interval = [number, number];
export type TimelineEvent = { kind: string; at: Date };

/** Down intervals from one alarm's timeline, clipped to [from, to). Still open at the end = down until `to`. */
export function outageIntervals(events: TimelineEvent[], from: number, to: number): Interval[] {
  const out: Interval[] = [];
  let start: number | null = null;
  for (const e of [...events].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const t = e.at.getTime();
    if ((e.kind === "OPENED" || e.kind === "REOPENED") && start === null) start = t;
    else if (e.kind === "CLEARED" && start !== null) { out.push([start, t]); start = null; }
  }
  if (start !== null) out.push([start, Math.max(start, to)]);
  return clip(out, from, to);
}

export function clip(list: Interval[], from: number, to: number): Interval[] {
  return list.map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as Interval).filter(([a, b]) => b > a);
}

export function merge(list: Interval[]): Interval[] {
  const sorted = [...list].sort((x, y) => x[0] - y[0]);
  const out: Interval[] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const total = (list: Interval[]) => list.reduce((sum, [a, b]) => sum + (b - a), 0);

/** Parts of `list` outside `holes`. */
export function subtract(list: Interval[], holes: Interval[]): Interval[] {
  const gaps = merge(holes);
  const out: Interval[] = [];
  for (const [a, b] of merge(list)) {
    let cursor = a;
    for (const [h0, h1] of gaps) {
      if (h1 <= cursor || h0 >= b) continue;
      if (h0 > cursor) out.push([cursor, h0]);
      cursor = Math.max(cursor, h1);
      if (cursor >= b) break;
    }
    if (cursor < b) out.push([cursor, b]);
  }
  return out;
}

export type AvailabilitySummary = {
  monitoredMs: number;
  downMs: number;
  plannedMs: number;
  unplannedMs: number;
  /** Excluding planned maintenance (the figure to hold against an SLA). Null if not monitored in the period. */
  availabilityPct: number | null;
  /** Including planned maintenance. */
  availabilityAllPct: number | null;
  /** Outages with unplanned time. */
  outages: number;
  longestMs: number;
  /** Mean time to restore over those outages. */
  mttrMs: number | null;
};

const pct = (up: number, of: number) => (of > 0 ? Math.round((up / of) * 1_000_000) / 10_000 : null);

/** `outages` may overlap (several alarms); `maintenance` are the windows covering this device. */
export function summarize(input: { from: number; to: number; outages: Interval[]; maintenance: Interval[] }): AvailabilitySummary {
  const { from, to } = input;
  const monitoredMs = Math.max(0, to - from);
  const down = merge(clip(input.outages, from, to));
  const maintenance = merge(clip(input.maintenance, from, to));
  const unplanned = subtract(down, maintenance);
  const downMs = total(down);
  const unplannedMs = total(unplanned);
  // One outage = one merged down interval with any unplanned part; its length is its unplanned time.
  const perOutage = down.map((o) => total(subtract([o], maintenance))).filter((ms) => ms > 0);
  return {
    monitoredMs, downMs, plannedMs: downMs - unplannedMs, unplannedMs,
    availabilityPct: pct(monitoredMs - unplannedMs, monitoredMs),
    availabilityAllPct: pct(monitoredMs - downMs, monitoredMs),
    outages: perOutage.length,
    longestMs: perOutage.length ? Math.max(...perOutage) : 0,
    mttrMs: perOutage.length ? Math.round(perOutage.reduce((a, b) => a + b, 0) / perOutage.length) : null,
  };
}

/** Maintenance windows that cover a device: on it, on an upstream device "with everything downstream", or on its site. */
export function windowsFor<T extends { deviceId: string | null; includeDownstream: boolean; siteAssetId: string | null; startsAt: Date; endsAt: Date }>(
  device: { id: string; siteAssetId: string | null },
  parentOf: Map<string, string | null>,
  windows: T[],
): Interval[] {
  const ancestors = new Set<string>();
  let cursor = parentOf.get(device.id) ?? null;
  for (let guard = 0; cursor && guard < 64 && !ancestors.has(cursor); guard += 1) { ancestors.add(cursor); cursor = parentOf.get(cursor) ?? null; }
  return windows
    .filter((w) => w.deviceId === device.id || (w.deviceId && w.includeDownstream && ancestors.has(w.deviceId)) || (w.siteAssetId && w.siteAssetId === device.siteAssetId))
    .map((w) => [w.startsAt.getTime(), w.endsAt.getTime()] as Interval);
}

/** Network figure: availability weighted by monitored time. */
export function overall(summaries: AvailabilitySummary[]) {
  const monitored = summaries.reduce((s, x) => s + x.monitoredMs, 0);
  const unplanned = summaries.reduce((s, x) => s + x.unplannedMs, 0);
  return {
    availabilityPct: pct(monitored - unplanned, monitored),
    unplannedMs: unplanned,
    outages: summaries.reduce((s, x) => s + x.outages, 0),
  };
}
