import { describe, expect, it } from "vitest";
import { downCause, HUAWEI_ONT, isHuaweiOlt, lightDbm, lightLevel, normalizeSerial, ontIndex, ontSerial, runStatus, temperatureC } from "@/lib/nms/olt-huawei";

/** Values as they came from a real Huawei SmartAX OLT walk (2026-11-24). */
describe("Huawei OLT ONT tables", () => {
  it("reads the PON port and ONT number from the index", () => {
    expect(ontIndex(`.${HUAWEI_ONT.runStatus}.4194312192.63`, HUAWEI_ONT.runStatus)).toEqual({ pon: 4194312192, ont: 63, key: "4194312192.63" });
    expect(ontIndex(`${HUAWEI_ONT.runStatus}.4194312192`, HUAWEI_ONT.runStatus)).toBeNull();
  });

  it("turns the 8-byte serial into the label form, and accepts either form when typed", () => {
    expect(ontSerial(Buffer.from([0x48, 0x57, 0x54, 0x43, 0x9d, 0x52, 0xa4, 0xa4]))).toBe("HWTC9D52A4A4");
    expect(normalizeSerial("485754439D52A4A4")).toBe("HWTC9D52A4A4");
    expect(normalizeSerial(" hwtc-9d52a4a4 ")).toBe("HWTC9D52A4A4");
    expect(normalizeSerial("")).toBeNull();
  });

  it("status, why it went down, light and temperature", () => {
    expect([runStatus(1), runStatus(2), runStatus(5)]).toEqual(["ONLINE", "OFFLINE", "UNKNOWN"]);
    expect([downCause(13), downCause(2), downCause(1), downCause(33), downCause(-1)]).toEqual(["DYING_GASP", "LOS", "LOS", "OTHER", null]);
    expect([lightDbm(-2568, "rx"), lightDbm(2147483647, "rx"), lightDbm(714, "rx"), lightDbm(233, "tx")]).toEqual([-25.68, null, null, 2.33]);
    expect([temperatureC(53), temperatureC(2147483647)]).toEqual([53, null]);
    expect([lightLevel(-20), lightLevel(-26), lightLevel(-27.5), lightLevel(-30), lightLevel(null)]).toEqual(["GOOD", "MARGINAL", "WEAK", "CRITICAL", null]);
  });

  it("recognises a Huawei OLT by vendor or by its SNMP identity", () => {
    expect(isHuaweiOlt({ kind: "OLT", vendor: "Huawei", sysObjectId: null })).toBe(true);
    expect(isHuaweiOlt({ kind: "OLT", vendor: null, sysObjectId: ".1.3.6.1.4.1.2011.2.316" })).toBe(true);
    expect(isHuaweiOlt({ kind: "ROUTER", vendor: "Huawei", sysObjectId: null })).toBe(false);
    expect(isHuaweiOlt({ kind: "OLT", vendor: "ZTE", sysObjectId: ".1.3.6.1.4.1.3902" })).toBe(false);
  });
});
