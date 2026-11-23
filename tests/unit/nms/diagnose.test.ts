import { describe, expect, it } from "vitest";
import { adviceFor, classifySnmpError, type Diagnosis } from "@/lib/nms/diagnose";
import { enterpriseOf, identify } from "@/lib/nms/identify";

describe("identify", () => {
  it("reads the real CCR2004's identity", () => {
    expect(identify({ sysObjectId: "1.3.6.1.4.1.14988.1", sysDescr: "RouterOS CCR2004-16G-2S+ 7.25.1" }))
      .toMatchObject({ vendor: "MikroTik", model: "CCR2004-16G-2S+", version: "7.25.1", source: "ENTERPRISE" });
  });
  it("recognises vendors by enterprise number, and OLT vendors with what works today", () => {
    expect(enterpriseOf(".1.3.6.1.4.1.2011.2.248")).toBe("2011");
    expect(enterpriseOf("1.3.6.1.2.1.1")).toBeNull();
    const huawei = identify({ sysObjectId: "1.3.6.1.4.1.2011.2.248", sysDescr: "Huawei Integrated Access Software" });
    expect(huawei).toMatchObject({ vendor: "Huawei", model: null });
    expect(huawei.support).toContain("N4");
    expect(identify({ sysObjectId: "1.3.6.1.4.1.3902.1082", sysDescr: "ZXA10" }).vendor).toBe("ZTE");
    expect(identify({ sysObjectId: "1.3.6.1.4.1.99999.1", sysDescr: "V-SOL GPON OLT" })).toMatchObject({ vendor: "VSOL", source: "DESCRIPTION" });
    expect(identify({ sysObjectId: "1.3.6.1.4.1.99999.1", sysDescr: "Something" })).toMatchObject({ vendor: null, source: null });
    // A MikroTik description in an unexpected format keeps model and version empty rather than guessing.
    expect(identify({ sysObjectId: "1.3.6.1.4.1.14988.1", sysDescr: "router" })).toMatchObject({ vendor: "MikroTik", model: null, version: null });
  });
});

describe("advice", () => {
  const base = (over: Partial<Omit<Diagnosis, "advice">> = {}): Omit<Diagnosis, "advice"> => ({
    allowed: true,
    ping: { tried: true, ok: true, rttMs: 1.2 },
    snmp: { tried: true, ok: true, failure: null, error: null, ms: 800 },
    identity: identify({ sysObjectId: "1.3.6.1.4.1.14988.1", sysDescr: "RouterOS CCR2004-16G-2S+ 7.25.1" }),
    system: { sysName: "TN-CORE-RB", sysDescr: "RouterOS CCR2004-16G-2S+ 7.25.1", uptimeSeconds: 600 },
    found: { interfaces: 20, up: 6, optical: 2, electrical: 16, virtual: 2, cpu: true, memory: true, disk: true, sensors: 1, optics: 2 },
    ...over,
  });
  const levels = (a: ReturnType<typeof adviceFor>) => a.map((x) => x.level);

  it("passes a healthy MikroTik", () => {
    const a = adviceFor(base(), "V2C");
    expect(levels(a)).toEqual(["ok", "ok", "ok"]);
    expect(a[2].text).toContain("MikroTik CCR2004-16G-2S+ 7.25.1");
  });
  it("stops at a network that is not allowed", () => {
    const a = adviceFor(base({ allowed: false }), "V2C");
    expect(a).toHaveLength(1);
    expect(a[0].text).toContain("allowed management networks");
  });
  it("explains silence, blocked ping and SNMP time-outs", () => {
    const silent = adviceFor(base({ ping: { tried: true, ok: false, rttMs: null }, snmp: { tried: true, ok: false, failure: "TIMEOUT", error: "Request timed out", ms: null }, found: null, identity: null }), "V2C");
    expect(silent[0].text).toContain("route to the management network");
    expect(silent[1].text).toContain("wrong community");
    expect(silent[1].text).toContain("addresses=");
    const noIcmp = adviceFor(base({ ping: { tried: true, ok: false, rttMs: null } }), "V2C");
    expect(noIcmp[0]).toMatchObject({ level: "warn" });
    expect(noIcmp[0].text).toContain("ICMP");
    const v3 = adviceFor(base({ snmp: { tried: true, ok: false, failure: "AUTH", error: "usmStatsWrongDigests", ms: null }, found: null }), "V3");
    expect(v3[1].text).toContain("SHA1 and AES");
  });
  it("warns about restricted views and missing readings", () => {
    const a = adviceFor(base({ found: { interfaces: 0, up: 0, optical: 0, electrical: 0, virtual: 0, cpu: false, memory: false, disk: false, sensors: 0, optics: 0 } }), "V2C");
    expect(a.filter((x) => x.level === "warn").map((x) => x.text).join(" ")).toMatch(/IF-MIB.*HOST-RESOURCES.*14988/);
  });
  it("classifies SNMP errors", () => {
    expect(classifySnmpError("Request timed out")).toBe("TIMEOUT");
    expect(classifySnmpError("Report PDU: usmStatsUnknownUserNames")).toBe("AUTH");
    expect(classifySnmpError("EHOSTUNREACH")).toBe("OTHER");
  });
});
