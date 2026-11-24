import { describe, expect, it } from "vitest";
import { alarmText, largestBurst, ponAlarms, type OntForAlarm } from "@/lib/nms/ont-alarms";

const NOW = new Date("2026-11-24T12:00:00Z");
const min = (m: number) => new Date(NOW.getTime() - m * 60_000);
const ont = (pon: number, status: string, cause: string | null, wentMinAgo: number | null, ref?: string): OntForAlarm =>
  ({ ponIfIndex: pon, status, lastDownCause: cause, lastWentOfflineAt: wentMinAgo === null ? null : min(wentMinAgo), customer: ref ? { accountRef: ref } : null });

describe("grouped ONT alarms", () => {
  it("finds the largest burst within the window", () => {
    expect(largestBurst([0, 1, 2, 100, 101].map((m) => m * 60_000), 30 * 60_000)).toBe(3);
    expect(largestBurst([], 1000)).toBe(0);
  });

  it("raises a fibre alarm for a burst of lost signal, not for scattered single ONTs", () => {
    const port = [ont(1, "OFFLINE", "LOS", 5, "A1"), ont(1, "OFFLINE", "LOS", 6, "A2"), ont(1, "OFFLINE", "LOS", 8), ...Array.from({ length: 7 }, () => ont(1, "ONLINE", null, null))];
    const scattered = [ont(2, "OFFLINE", "LOS", 10), ont(2, "OFFLINE", "LOS", 200), ont(2, "OFFLINE", "LOS", 600), ont(2, "ONLINE", null, null)];
    const old = [ont(3, "OFFLINE", "LOS", 60 * 30), ont(3, "OFFLINE", "LOS", 60 * 30), ont(3, "OFFLINE", "LOS", 60 * 30)]; // over 24 h ago
    const firstRead = [ont(4, "OFFLINE", "LOS", null), ont(4, "OFFLINE", "LOS", null), ont(4, "OFFLINE", "LOS", null)]; // never seen going down
    const alarms = ponAlarms([...port, ...scattered, ...old, ...firstRead], NOW);
    expect(alarms).toEqual([expect.objectContaining({ pon: 1, type: "PON_LOS", count: 3, burst: 3, total: 10, customers: ["A1", "A2"], severity: "MAJOR" })]);
    expect(alarmText(alarms[0], "GPON 0/1/0").title).toBe("GPON 0/1/0: 3 ONTs lost signal (fibre)");
  });

  it("is critical when half the port or 16+ ONTs drop; power cuts are a separate, lower alarm", () => {
    const half = [ont(1, "OFFLINE", "LOS", 1), ont(1, "OFFLINE", "LOS", 2), ont(1, "OFFLINE", "LOS", 3), ont(1, "ONLINE", null, null)];
    const power = Array.from({ length: 5 }, (_, i) => ont(2, "OFFLINE", "DYING_GASP", i));
    const alarms = ponAlarms([...half, ...power], NOW);
    expect(alarms.map((a) => [a.pon, a.type, a.severity])).toEqual([[1, "PON_LOS", "CRITICAL"], [2, "PON_POWER", "MINOR"]]);
    expect(alarmText(alarms[1], "GPON 0/1/1").title).toBe("GPON 0/1/1: 5 customers lost power");
  });

  it("clears when the ONTs come back (fewer than 3 of the burst still down)", () => {
    expect(ponAlarms([ont(1, "OFFLINE", "LOS", 5), ont(1, "ONLINE", "LOS", 6), ont(1, "ONLINE", "LOS", 8)], NOW)).toEqual([]);
  });
});
