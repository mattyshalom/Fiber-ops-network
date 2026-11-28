import { describe, expect, it } from "vitest";
import { isSessionInterface } from "./session-interfaces";

describe("session interfaces", () => {
  it("recognises MikroTik dynamic customer sessions", () => {
    for (const n of ["<pppoe-IFB201>", "<pppoe-ada.okoro>", " <l2tp-branch1>", "<sstp-vpn>", "<ovpn-x>", "<pptp-y>", "<PPPOE-UPPER>"]) expect(isSessionInterface(n)).toBe(true);
  });
  it("keeps real ports, VLANs and server definitions", () => {
    for (const n of ["sfp-sfpplus1", "ether1", "vlan100", "pppoe-out1", "pppoe-in", "bridge-pppoe", "gpon0/1", "", null, undefined]) expect(isSessionInterface(n)).toBe(false);
  });
});
