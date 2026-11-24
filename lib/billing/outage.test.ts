import { describe, expect, it } from "vitest";
import { inQuietHours, outageText, outageVariables, readOutageSettings, whatHappened } from "@/lib/billing/outage";

describe("outage notices", () => {
  it("quiet hours across midnight and within a day", () => {
    const night = { quietFrom: "21:00", quietTo: "07:00" };
    expect(["21:00", "23:59", "00:00", "06:59"].map((t) => inQuietHours(t, night))).toEqual([true, true, true, true]);
    expect(["07:00", "12:00", "20:59"].map((t) => inQuietHours(t, night))).toEqual([false, false, false]);
    expect(inQuietHours("13:00", { quietFrom: "12:00", quietTo: "14:00" })).toBe(true);
    expect(inQuietHours("03:00", { quietFrom: "00:00", quietTo: "00:00" })).toBe(false);
  });

  it("defaults: off, 15 minutes, 21:00 to 07:00, outage types", () => {
    expect(readOutageSettings({})).toEqual({ enabled: false, delayMinutes: 15, quietFrom: "21:00", quietTo: "07:00", restored: true, categories: ["CABLE_DAMAGE", "POWER_FAILURE", "EQUIPMENT_FAILURE", "SERVICE_OUTAGE"] });
  });

  it("says what happened in plain words", () => {
    const v = { first: "Ada", what: whatHappened("POWER_FAILURE"), link: "https://x/my/1", org: "ThinkNet" };
    expect(outageText("OUTAGE", v).text).toContain("We know about a power failure affecting internet service in your area");
    expect(outageText("RESTORED", v).subject).toBe("Your internet service is back");
    expect(outageVariables("OUTAGE", v)).toEqual(["Ada", "a power failure", "https://x/my/1"]);
    expect(outageVariables("RESTORED", v)).toEqual(["Ada", "https://x/my/1"]);
    expect(whatHappened("OTHER")).toBe("a network fault");
  });
});
