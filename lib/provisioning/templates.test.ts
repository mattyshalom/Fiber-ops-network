import { describe, expect, it } from "vitest";
import { CLI_ERROR, DEFAULT_TEMPLATES, ponPath, portParts, readProvisioningSettings, render, serialHex, suggestName, templateProblem, VERIFIED, VSOL_TEMPLATES } from "@/lib/provisioning/templates";

describe("ONU command templates (VSOL)", () => {
  const values = { pon: "0/1", onu: 3, serial: "vsol12ab34cd", profile: "HG-4GE", name: "IFB231" };

  it("registering builds the commands from validated values, with the VLAN lines in place of {service}", () => {
    const r = render("ONU_AUTHORIZE", { ...values, vlan: 100 });
    expect(r).toEqual({ commands: [
      "configure terminal", "interface gpon 0/1", "onu add 3 profile HG-4GE sn VSOL12AB34CD", "onu 3 desc IFB231",
      "onu 3 service-port 1 gemport 1 uservlan 100 vlan 100", "onu 3 portvlan veip 1 mode tag vlan 100", "exit", "exit", "write",
    ] });
  });

  it("without a VLAN there are no service lines", () => {
    const r = render("ONU_AUTHORIZE", values);
    expect("commands" in r && r.commands.some((c) => c.includes("vlan"))).toBe(false);
  });

  it("refuses values that could change the command", () => {
    expect(render("ONU_AUTHORIZE", { ...values, serial: "VSOL12AB34CD; reboot" })).toMatchObject({ error: expect.stringMatching(/4 letters and 8 hex/) });
    expect(render("ONU_RENAME", { pon: "0/1", onu: 3, name: "Ada Obi" })).toMatchObject({ error: expect.stringMatching(/no spaces/) });
    expect(render("ONU_RENAME", { pon: "0/1", onu: 3, name: "x\nwrite erase" })).toMatchObject({ error: expect.any(String) });
    expect(render("ONU_REBOOT", { pon: "0/1", onu: 129 })).toMatchObject({ error: expect.stringMatching(/1 to 128/) });
    expect(render("ONU_REBOOT", { pon: "0/1 ; no onu 1", onu: 1 })).toMatchObject({ error: expect.stringMatching(/PON/) });
    expect(render("ONU_AUTHORIZE", { ...values, vlan: 5000 })).toMatchObject({ error: expect.stringMatching(/4094/) });
  });

  it("removing and disabling are single, plain commands", () => {
    expect(render("ONU_REMOVE", { pon: "0/2", onu: 7 })).toEqual({ commands: ["configure terminal", "interface gpon 0/2", "no onu 7", "exit", "exit", "write"] });
    expect(render("ONU_DISABLE", { pon: "0/2", onu: 7 })).toMatchObject({ commands: expect.arrayContaining(["onu 7 deactivate"]) });
  });

  it("checks edited templates: known placeholders only, {service} once in registering, plain characters", () => {
    expect(templateProblem("ONU_AUTHORIZE", VSOL_TEMPLATES.ONU_AUTHORIZE)).toBeNull();
    expect(templateProblem("ONU_AUTHORIZE", ["onu add {onu} sn {serial}"])).toMatch(/\{service\}/);
    expect(templateProblem("ONU_REBOOT", ["onu {onu} reboot {serial}"])).toMatch(/cannot be used here/);
    expect(templateProblem("ONU_REBOOT", ["onu {onu} reboot\ttab"])).toMatch(/plain characters/);
    expect(templateProblem("ONU_REBOOT", ["onu {onu reboot"])).toMatch(/unmatched/);
    expect(templateProblem("ONU_REBOOT", [])).toMatch(/1 to 30/);
  });

  it("an organization's corrected template replaces the default; the rest stay", () => {
    const s = readProvisioningSettings({ provisioning: { profiles: ["HG-4GE"], defaultVlan: 100, templates: { ONU_REBOOT: ["interface gpon {pon}", "onu reboot {onu}"] } } });
    expect(s.changed).toEqual(["ONU_REBOOT"]);
    expect(render("ONU_REBOOT", { pon: "0/1", onu: 2 }, s.templates)).toEqual({ commands: ["interface gpon 0/1", "onu reboot 2"] });
    expect(s.templates.ONU_REMOVE).toEqual(VSOL_TEMPLATES.ONU_REMOVE);
    // Broken stored settings fall back to the defaults rather than sending something odd.
    expect(readProvisioningSettings({ provisioning: { templates: { ONU_REBOOT: ["{serial}"] } } }).changed).toEqual([]);
  });

  it("names and PON ports", () => {
    expect(suggestName(["IFB231", "Ada Obi (Mrs)"])).toBe("IFB231-Ada-Obi-Mrs");
    expect(suggestName(["x".repeat(40)])).toHaveLength(32);
    expect(ponPath("GPON0/1")).toBe("0/1");
    expect(ponPath("gpon 0/12")).toBe("0/12");
    expect(ponPath("ether1")).toBeNull();
  });

  it("recognises an OLT refusing a command", () => {
    expect(CLI_ERROR.test("% Unknown command.")).toBe(true);
    expect(CLI_ERROR.test("Error: onu 3 already exists")).toBe(true);
    expect(CLI_ERROR.test("")).toBe(false);
    expect(CLI_ERROR.test("onu 3 added successfully")).toBe(false);
  });
});

describe("Huawei and ZTE templates (T12, unverified)", () => {
  it("reads frame / slot / port from each make's PON port names", () => {
    expect(portParts("GPON0/1")).toEqual({ pon: "0/1", frame: "0", slot: "0", port: "1" });
    expect(portParts("GPON 0/1/0")).toEqual({ pon: "0/1/0", frame: "0", slot: "1", port: "0" });
    expect(portParts("gpon-olt_1/2/3")).toEqual({ pon: "1/2/3", frame: "1", slot: "2", port: "3" });
    expect(portParts("ether1")).toBeNull();
    expect(serialHex("HWTC12AB34CD")).toBe("4857544312AB34CD");
  });

  it("Huawei: ont add on the port with the serial in hex, the service port in config mode", () => {
    const r = render("ONU_AUTHORIZE", { pon: "0/1/0", onu: 0, serial: "hwtc12ab34cd", profile: "FTTH_100M", name: "IFB231", vlan: 100 }, DEFAULT_TEMPLATES.HUAWEI, "HUAWEI");
    expect(r).toEqual({ commands: [
      "config", "interface gpon 0/1", "ont add 0 0 sn-auth 4857544312AB34CD omci ont-lineprofile-name FTTH_100M ont-srvprofile-name FTTH_100M desc IFB231", "quit",
      "service-port vlan 100 gpon 0/1/0 ont 0 gemport 1 multi-service user-vlan 100 tag-transform translate", "quit", "save",
    ] });
    expect(render("ONU_REMOVE", { pon: "0/1/0", onu: 5 }, DEFAULT_TEMPLATES.HUAWEI, "HUAWEI")).toMatchObject({ commands: expect.arrayContaining(["undo service-port port 0/1/0 ont 5", "ont delete 0 5"]) });
    expect(render("ONU_REBOOT", { pon: "0/1/0", onu: 128 }, DEFAULT_TEMPLATES.HUAWEI, "HUAWEI")).toMatchObject({ error: "ONU numbers on this OLT are 0 to 127." });
  });

  it("ZTE: onu type and sn on the gpon-olt port, then the ONU's own interface", () => {
    const r = render("ONU_AUTHORIZE", { pon: "1/2/3", onu: 5, serial: "ZTEGC1234567", profile: "ZTE-F660", name: "IFB231", vlan: 200 }, DEFAULT_TEMPLATES.ZTE, "ZTE");
    expect("commands" in r && r.commands).toEqual(["configure terminal", "interface gpon-olt_1/2/3", "onu 5 type ZTE-F660 sn ZTEGC1234567", "exit", "interface gpon-onu_1/2/3:5", "name IFB231",
      "tcont 1 profile default", "gemport 1 tcont 1", "service-port 1 vport 1 user-vlan 200 vlan 200", "exit", "exit", "write"]);
    expect(render("ONU_REBOOT", { pon: "1/2/3", onu: 0 }, DEFAULT_TEMPLATES.ZTE, "ZTE")).toMatchObject({ error: "ONU numbers on this OLT are 1 to 128." });
  });

  it("each make keeps its own profiles and templates", () => {
    const stored = { provisioning: { profiles: ["VSOL-P"], templates: {}, vendors: { HUAWEI: { profiles: ["FTTH_100M"], templates: { ONU_REBOOT: ["config", "interface gpon {frame}/{slot}", "ont reset {port} {onu}"] } } } } };
    expect(readProvisioningSettings(stored).profiles).toEqual(["VSOL-P"]);
    const h = readProvisioningSettings(stored, "HUAWEI");
    expect(h).toMatchObject({ profiles: ["FTTH_100M"], changed: ["ONU_REBOOT"] });
    expect(h.templates.ONU_REMOVE).toEqual(DEFAULT_TEMPLATES.HUAWEI.ONU_REMOVE);
    expect(readProvisioningSettings(stored, "ZTE")).toMatchObject({ profiles: [], changed: [] });
    expect(VERIFIED).toEqual({ VSOL: false, HUAWEI: false, ZTE: false });
  });

  it("Huawei's failure messages count as refusals", () => {
    expect(CLI_ERROR.test("Failure: SN already exists")).toBe(true);
    expect(CLI_ERROR.test("Number of ONTs that can be added: 1, success: 1")).toBe(false);
  });
});
