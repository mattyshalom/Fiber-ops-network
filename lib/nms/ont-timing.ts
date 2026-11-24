/**
 * Matching ONTs to customers by timing (docs/p7-nms.md §29): when an ONT goes
 * offline and a PPPoE session ends at the same moment — or comes back as one
 * starts — more than once, they are almost certainly the same customer.
 *
 * ONT changes are only seen at status reads (every 5 minutes), so an ONT event
 * matches a session event from 1 minute after it back to 7 minutes before it.
 * Moments when several sessions change together (a power cut in an area) say
 * nothing about who is who and are ignored.
 */

export type OntEvent = { ontId: string; kind: "OFFLINE" | "ONLINE"; at: Date };
export type SessionEvent = { username: string; kind: "STOP" | "START"; at: Date };
export type TimingMatch = { username: string; hits: number };

export const TIMING = { beforeMs: 7 * 60_000, afterMs: 60_000, maxSessionsPerEvent: 2, minHits: 2 };

export function timingMatches(ontEvents: OntEvent[], sessions: SessionEvent[], opts = TIMING): Map<string, TimingMatch> {
  const stops = sessions.filter((s) => s.kind === "STOP").sort((a, b) => a.at.getTime() - b.at.getTime());
  const starts = sessions.filter((s) => s.kind === "START").sort((a, b) => a.at.getTime() - b.at.getTime());
  const hits = new Map<string, Map<string, number>>();
  for (const e of ontEvents) {
    const pool = e.kind === "OFFLINE" ? stops : starts;
    const t = e.at.getTime();
    const near = new Set(pool.filter((s) => s.at.getTime() >= t - opts.beforeMs && s.at.getTime() <= t + opts.afterMs).map((s) => s.username));
    if (!near.size || near.size > opts.maxSessionsPerEvent) continue;
    const per = hits.get(e.ontId) ?? new Map<string, number>();
    for (const u of near) per.set(u, (per.get(u) ?? 0) + 1);
    hits.set(e.ontId, per);
  }
  const out = new Map<string, TimingMatch>();
  for (const [ontId, per] of hits) {
    const ranked = [...per.entries()].sort((a, b) => b[1] - a[1]);
    const [top, second] = ranked;
    if (top && top[1] >= opts.minHits && (!second || top[1] > second[1])) out.set(ontId, { username: top[0], hits: top[1] });
  }
  return out;
}
