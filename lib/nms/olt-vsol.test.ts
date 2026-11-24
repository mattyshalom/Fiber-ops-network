import { describe, expect, it } from "vitest";
import { isVsolOlt, vsolDownCause, vsolName, vsolNumber, vsolPonIfIndex, vsolSerial, vsolStatus } from "@/lib/nms/olt-vsol";

/** Values as they came from a real VSOL V1600GS walk (2026-11-24). */
describe("VSOL OLT ONU tables", () => {
  it("status and the down reason as text", () => {
    expect([vsolStatus(1), vsolStatus(2), vsolStatus(9)]).toEqual(["ONLINE", "OFFLINE", "UNKNOWN"]);
    expect([vsolDownCause(Buffer.from("Power Off")), vsolDownCause("Onu Los"), vsolDownCause("N/A"), vsolDownCause("Deactivated")]).toEqual(["DYING_GASP", "LOS", null, "OTHER"]);
  });

  it("numbers sent as text, serials and names", () => {
    expect([vsolNumber(Buffer.from("-12.15"), -50, 3), vsolNumber("2.17", -10, 10), vsolNumber("N/A", -50, 3), vsolNumber("", -50, 3), vsolNumber("46.22", -40, 120), vsolNumber("0.00", -50, 3)]).toEqual([-12.15, 2.17, null, null, 46.22, null]);
    expect(vsolSerial(Buffer.from("ZTEGda515910"))).toBe("ZTEGDA515910");
    expect([vsolName("N/A"), vsolName(Buffer.from("Ada Obi"))]).toEqual([null, "Ada Obi"]);
  });

  it("PON n is the port named GPON0/n", () => {
    const ports = [{ ifIndex: 4, name: "GPON0/1" }, { ifIndex: 5, name: "GPON0/2" }, { ifIndex: 7, name: "GPON01ONU1" }];
    expect([vsolPonIfIndex(1, ports), vsolPonIfIndex(2, ports), vsolPonIfIndex(3, ports)]).toEqual([4, 5, 3]);
  });

  it("recognises a VSOL OLT by vendor or SNMP identity", () => {
    expect(isVsolOlt({ kind: "OLT", vendor: "Vsol", sysObjectId: null })).toBe(true);
    expect(isVsolOlt({ kind: "OLT", vendor: null, sysObjectId: "1.3.6.1.4.1.37950.1.1.5.10.14.1" })).toBe(true);
    expect(isVsolOlt({ kind: "OLT", vendor: "Huawei", sysObjectId: "1.3.6.1.4.1.2011.2.316" })).toBe(false);
  });
});
