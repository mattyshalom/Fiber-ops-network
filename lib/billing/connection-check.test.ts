import { describe, expect, it } from "vitest";
import { diagnose, type CheckInput } from "@/lib/billing/connection-check";

const T = new Date("2026-11-24T10:00:00Z");
const live = (online: boolean) => [{ status: "ACTIVE", online }];
const ont = (status: string, cause: string | null = null, rxDbm: number | null = -20): CheckInput["ont"] => ({ status, cause, rxDbm, since: T, checkedAt: T });
const state = (i: CheckInput) => diagnose(i).state;

describe("is my internet down?", () => {
  it("account first: paused or not active yet", () => {
    expect(state({ services: [{ status: "SUSPENDED", online: false }], ont: ont("OFFLINE", "LOS"), areaFault: null })).toBe("PAUSED");
    expect(state({ services: [{ status: "PENDING", online: false }], ont: null, areaFault: null })).toBe("NOT_ACTIVE");
  });

  it("a known fault in the area wins over the customer's own ONT", () => {
    const c = diagnose({ services: live(false), ont: ont("OFFLINE", "LOS"), areaFault: { title: "a fibre fault on the network", since: T } });
    expect(c).toMatchObject({ state: "AREA_FAULT", tone: "bad", report: false });
    expect(c.advice[0]).toContain("You do not need to report it");
  });

  it("power off, no signal, or the router not logged in", () => {
    expect(diagnose({ services: live(false), ont: ont("OFFLINE", "DYING_GASP"), areaFault: null })).toMatchObject({ state: "POWER_OFF", report: true });
    expect(state({ services: live(false), ont: ont("OFFLINE", "LOS"), areaFault: null })).toBe("NO_SIGNAL");
    expect(state({ services: live(false), ont: ont("OFFLINE", null), areaFault: null })).toBe("NO_SIGNAL");
    expect(state({ services: live(false), ont: ont("ONLINE"), areaFault: null })).toBe("ROUTER_NOT_CONNECTED");
    expect(state({ services: live(false), ont: null, areaFault: null })).toBe("OFFLINE_UNKNOWN");
  });

  it("connected: fine, or warned about weak light", () => {
    expect(diagnose({ services: live(true), ont: ont("ONLINE", null, -21.5), areaFault: null })).toMatchObject({ state: "OK", tone: "ok", lightDbm: -21.5 });
    const weak = diagnose({ services: live(true), ont: ont("ONLINE", null, -27.8), areaFault: null });
    expect(weak).toMatchObject({ state: "WEAK_SIGNAL", report: true });
    expect(weak.advice[0]).toContain("-27.8 dBm");
    expect(state({ services: live(true), ont: null, areaFault: null })).toBe("OK");
  });
});
