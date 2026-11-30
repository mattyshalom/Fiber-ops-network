import { describe, expect, it } from "vitest";
import { CLI_ERROR, ponPath, readProvisioningSettings, render, suggestName, templateProblem, VSOL_TEMPLATES } from "@/lib/provisioning/templates";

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
