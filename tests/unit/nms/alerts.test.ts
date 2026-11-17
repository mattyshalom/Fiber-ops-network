import { describe, expect, it } from "vitest";
import { noticesFor, type FeedEvent } from "@/app/nms-alert-watcher";

let next = 1;
const ev = (kind: string, alarm: Partial<FeedEvent["alarm"]> = {}, actor: FeedEvent["actor"] = null): FeedEvent => ({
  id: String(next++), kind, at: "2026-11-16T10:46:00Z", note: null, actor,
  alarm: {
    id: "a1", type: "DEVICE_DOWN", severity: "CRITICAL", state: "OPEN", title: "core-1 is down", detail: "No reply to ping or SNMP.",
    openedAt: "2026-11-16T10:00:00Z", clearedAt: null, suppressedReason: null, deviceId: "d1", occurrences: 1, ...alarm,
  },
});

describe("which alarm events are announced", () => {
  it("announces critical and major alarms when they open", () => {
    const [n] = noticesFor([ev("OPENED")]);
    expect(n).toMatchObject({ tone: "down", title: "core-1 is down", body: "No reply to ping or SNMP.", deviceId: "d1" });
    expect(noticesFor([ev("OPENED", { type: "INTERFACE_DOWN", severity: "MAJOR", title: "sfp-sfpplus1 on core-1 is down", detail: "Uplink" })])[0].title).toBe("sfp-sfpplus1 on core-1 is down");
  });

  it("announces recovery with how long it lasted, but not a hand-cleared alarm", () => {
    const cleared = { state: "CLEARED", clearedAt: "2026-11-16T10:46:00Z" };
    expect(noticesFor([ev("CLEARED", cleared)])[0]).toMatchObject({ tone: "up", title: "core-1 is up again", body: "Down for 46 min." });
    expect(noticesFor([ev("CLEARED", cleared, { displayName: "NOC" })])).toEqual([]);
  });

  it("stays quiet for minor and warning alarms, held-back alarms, and alarms already cleared", () => {
    expect(noticesFor([ev("OPENED", { type: "HIGH_UTILIZATION", severity: "WARNING" })])).toEqual([]);
    expect(noticesFor([ev("OPENED", { type: "INTERFACE_DOWN", severity: "MINOR" })])).toEqual([]);
    expect(noticesFor([ev("OPENED", { suppressedReason: "MAINTENANCE" })])).toEqual([]);
    expect(noticesFor([ev("OPENED", { state: "CLEARED" })])).toEqual([]);
    expect(noticesFor([ev("CLEARED", { suppressedReason: "UPSTREAM_DOWN", state: "CLEARED" })])).toEqual([]);
    expect(noticesFor([ev("ACKNOWLEDGED", {}, { displayName: "NOC" }), ev("NOTE"), ev("SUPPRESSED")])).toEqual([]);
  });

  it("announces a degraded device even though it is minor, and a held-back alarm when it surfaces", () => {
    expect(noticesFor([ev("OPENED", { type: "DEVICE_DEGRADED", severity: "MINOR", title: "agg-1 is degraded" })])[0]).toMatchObject({ tone: "degraded" });
    expect(noticesFor([ev("SURFACED", { title: "agg-2 is down", severity: "MAJOR" })])[0].title).toBe("agg-2 is down");
  });

  it("marks a port that keeps coming back as flapping", () => {
    expect(noticesFor([ev("REOPENED", { type: "INTERFACE_DOWN", severity: "MAJOR", title: "ether2 on core-1 is down", detail: null, occurrences: 4 })])[0].body).toBe("Major alarm. Flapping: 4 times recently.");
  });
});
