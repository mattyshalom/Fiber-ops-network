import { describe, expect, it } from "vitest";
import { discoverySerial, lifecycleChanges, modelText, vendorFromSerial, type Placed } from "@/lib/nms/onu-discovery";

describe("ONU discovery helpers", () => {
  it("names the maker from the serial's letters", () => {
    expect(vendorFromSerial("ZTEGDA515910")).toEqual({ code: "ZTEG", name: "ZTE" });
    expect(vendorFromSerial("hwtc9d52a4a4")).toEqual({ code: "HWTC", name: "Huawei" });
    expect(vendorFromSerial("ABCD12345678")).toEqual({ code: "ABCD", name: "ABCD" });
    expect(vendorFromSerial("123")).toEqual({ code: null, name: null });
    expect(vendorFromSerial(null)).toEqual({ code: null, name: null });
  });

  it("reads auto-find serials sent as text or as 4 letters + 4 bytes", () => {
    expect(discoverySerial(Buffer.from("ZTEGda515910"))).toBe("ZTEGDA515910");
    expect(discoverySerial(Buffer.concat([Buffer.from("HWTC"), Buffer.from("9D52A4A4", "hex")]))).toBe("HWTC9D52A4A4");
    expect(discoverySerial("48575443 9D52A4A4")).toBe("HWTC9D52A4A4");
    expect(discoverySerial(Buffer.from(""))).toBeNull();
  });

  it("treats N/A and unknown models as none", () => {
    expect(modelText(Buffer.from("F670LV9.0"))).toBe("F670LV9.0");
    expect(modelText(Buffer.from("unknown"))).toBeNull();
    expect(modelText("N/A")).toBeNull();
  });

  it("sees a replacement (new serial in the same place) and a move (same serial, new place)", () => {
    const at = (pon: number, ont: number, serial: string | null, customerId: string | null = null, deviceId = "olt-1"): Placed => ({ id: `${deviceId}-${pon}-${ont}`, deviceId, pon, ont, serial, customerId, place: `${deviceId} PON ${pon} ONT ${ont}` });
    const before = [at(1, 1, "ZTEGA0000001", "ada"), at(1, 2, "ZTEGA0000002", "bayo"), at(1, 3, null)];
    const now = [
      { pon: 1, ont: 1, serial: "ZTEGB0000009" }, // Ada's ONT replaced
      { pon: 1, ont: 2, serial: "ZTEGA0000002" }, // unchanged
      { pon: 2, ont: 5, serial: "ZTEGA0000002" }, // Bayo's ONT also appears on PON 2 (moved; old place not cleared yet)
      { pon: 1, ont: 3, serial: "ZTEGC0000003" }, // first serial for a place that had none: nothing
      { pon: 1, ont: 4, serial: "ZTEGD0000004" }, // came from another OLT
    ];
    const elsewhere = [at(3, 7, "ZTEGD0000004", "chi", "olt-2")];
    expect(lifecycleChanges(before, now, "olt-1", elsewhere)).toEqual([
      { pon: 1, ont: 1, kind: "SERIAL_CHANGED", detail: "ZTEGA0000001 → ZTEGB0000009" },
      { pon: 2, ont: 5, kind: "MOVED", detail: "from olt-1 PON 1 ONT 2", carryCustomerFrom: "bayo" },
      { pon: 1, ont: 4, kind: "MOVED", detail: "from olt-2 PON 3 ONT 7", carryCustomerFrom: "chi" },
    ]);
  });
});
