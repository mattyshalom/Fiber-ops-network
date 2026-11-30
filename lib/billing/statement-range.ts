import { localDay } from "@/lib/billing/cycle";
import { rollupTimeZone } from "@/lib/nms/rollups";

/**
 * A statement's period from the query: ?from=YYYY-MM-DD&to=YYYY-MM-DD (local days, both included),
 * or ?months=N (the last N months up to today), default 3. At most two years.
 */
export function statementRange(q: URLSearchParams, now = new Date(), timeZone = rollupTimeZone()): { from: Date; to: Date } | { error: string } {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const tomorrow = localDay(now, timeZone, 1).start;
  if (q.get("from") || q.get("to")) {
    const f = q.get("from") ?? ""; const t = q.get("to") ?? "";
    if (!day.test(f) || !day.test(t)) return { error: "Give from and to as YYYY-MM-DD." };
    const from = localDay(new Date(`${f}T12:00:00Z`), timeZone).start;
    const to = localDay(new Date(`${t}T12:00:00Z`), timeZone, 1).start;
    if (!(from < to)) return { error: "The period ends before it starts." };
    if (to.getTime() - from.getTime() > 732 * 86_400_000) return { error: "A statement covers at most two years." };
    return { from, to };
  }
  const months = Math.min(24, Math.max(1, Number(q.get("months")) || 3));
  const from = new Date(tomorrow); from.setUTCMonth(from.getUTCMonth() - months);
  return { from: localDay(from, timeZone).start, to: tomorrow };
}
