import { describe, expect, it } from "vitest";
import { ontIndex } from "@/lib/nms/olt-huawei";
import { isZteOlt, ZTE_ONT, zteDownCause, zteLight, zteSerial, zteStatus, zteText } from "@/lib/nms/olt-zte";
import { profileFor, ZTE_PROFILE } from "@/lib/nms/onts";

/** ZTE C300 / C320 ONU tables (from ZTE's MIB; unverified on a real OLT). */
describe("ZTE OLT ONU tables", () => {
  it("phase state: working is online, the rest offline, and an offline state is also the reason", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 0, 9, "x"].map(zteStatus)).toEqual(["OFFLINE", "OFFLINE", "OFFLINE", "ONLINE", "OFFLINE", "OFFLINE", "OFFLINE", "UNKNOWN", "UNKNOWN", "UNKNOWN"]);
    expect([4, 2, 5, 7, 6, 1].map(zteDownCause)).toEqual([null, "LOS", "DYING_GASP", "OTHER", "OTHER", null]);
  });

  it("serials in the binary and the text form", () => {
    expect(zteSerial(Buffer.concat([Buffer.from("ZTEG"), Buffer.from("c0a1b2c3", "hex")]))).toBe("ZTEGC0A1B2C3");
    expect(zteSerial(Buffer.from("1,ZTEGc0a1b2c3"))).toBe("ZTEGC0A1B2C3");
    expect(zteSerial(Buffer.from("HWTC9D52A4A4"))).toBe("HWTC9D52A4A4");
    expect([zteSerial(Buffer.from("")), zteText(Buffer.from("IFB231-ADA\0")), zteText(Buffer.from(" "))]).toEqual([null, "IFB231-ADA", null]);
  });

  it("light: signed 16-bit × 0.002 − 30 dBm; no reading and implausible values are dropped", () => {
    expect(zteLight(5000, "rx")).toBe(-20);           // (−20 + 30) / 0.002
    expect(zteLight(65536 - 2500, "rx")).toBe(-35);   // below −30 dBm the value wraps negative
    expect(zteLight(16250, "tx")).toBe(2.5);
    expect([zteLight(65535, "rx"), zteLight(null, "rx"), zteLight(30000, "tx")]).toEqual([null, null, null]);
  });

  it("the light table's trailing .1 is dropped from the index", () => {
    expect(ontIndex(`.${ZTE_ONT.rxPower}.268501248.5.1`, ZTE_ONT.rxPower)).toEqual({ pon: 268501248, ont: 5, key: "268501248.5" });
    expect(ontIndex(`${ZTE_ONT.phaseState}.268501248.5`, ZTE_ONT.phaseState)).toEqual({ pon: 268501248, ont: 5, key: "268501248.5" });
    expect(ontIndex(`${ZTE_ONT.rxPower}.268501248.5.2`, ZTE_ONT.rxPower)).toBeNull();
  });

  it("recognises a ZTE OLT by vendor or SNMP identity, and reads it with the ZTE profile", () => {
    expect(isZteOlt({ kind: "OLT", vendor: "ZTE", sysObjectId: null })).toBe(true);
    expect(isZteOlt({ kind: "OLT", vendor: null, sysObjectId: ".1.3.6.1.4.1.3902.1082.1001.320" })).toBe(true);
    expect(isZteOlt({ kind: "OLT", vendor: null, sysObjectId: "1.3.6.1.4.1.39020.1" })).toBe(false);
    expect(isZteOlt({ kind: "ROUTER", vendor: "ZTE", sysObjectId: null })).toBe(false);
    expect(profileFor({ kind: "OLT", vendor: "ZTE", sysObjectId: null })).toBe(ZTE_PROFILE);
    expect(profileFor({ kind: "OLT", vendor: "Vsol", sysObjectId: null })?.vendor).toBe("VSOL");
  });
});
