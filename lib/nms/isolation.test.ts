import { describe, expect, it } from "vitest";
import { nextIsolation, PROBES_TO_ISOLATE, START } from "@/lib/nms/isolation";

const t0 = new Date("2026-12-02T18:00:00Z");
const at = (s: number) => new Date(t0.getTime() + s * 1000);

describe("poller off the management network", () => {
  it("pauses after two checks with no device answering, resumes on the first answer", () => {
    expect(PROBES_TO_ISOLATE).toBe(2);
    const one = nextIsolation(START, 2, 0, at(0));
    expect(one).toEqual({ isolated: false, misses: 1, since: null });
    const two = nextIsolation(one, 2, 0, at(10));
    expect(two).toEqual({ isolated: true, misses: 2, since: at(10) });
    // Stays paused, keeping the time it started.
    expect(nextIsolation(two, 2, 0, at(20))).toEqual({ isolated: true, misses: 3, since: at(10) });
    expect(nextIsolation(two, 2, 1, at(30))).toEqual(START);
  });

  it("one missed check is not enough, and with no device to ping it never pauses", () => {
    expect(nextIsolation(nextIsolation(START, 2, 0, at(0)), 2, 1, at(10))).toEqual(START);
    expect(nextIsolation({ isolated: false, misses: 1, since: null }, 0, 0, at(10))).toEqual(START);
  });
});
