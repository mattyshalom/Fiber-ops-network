import { describe, expect, it } from "vitest";
import { inRanges, parseLeases, parsePools, parseRanges, rangesSize } from "@/lib/ipam/dhcp";
import { parseIp } from "@/lib/ipam/ip";

/** Rows as RouterOS 7's REST API returns them (all values are strings). */
describe("MikroTik DHCP leases and pools", () => {
  it("leases: the address in use wins, MACs normalised, disabled and IPv6 left out", () => {
    const leases = parseLeases([
      { ".id": "*1", address: "10.20.0.50", "mac-address": "aa-bb-cc-dd-ee-01", "active-address": "10.20.0.51", "active-mac-address": "AA:BB:CC:DD:EE:02", "host-name": "Ada-Phone", server: "dhcp-lan", "active-server": "dhcp-lan", status: "bound", dynamic: "true", "expires-after": "8m12s", disabled: "false" },
      { ".id": "*2", address: "10.20.0.10", "mac-address": "AA:BB:CC:DD:EE:03", server: "dhcp-lan", status: "waiting", dynamic: "false", comment: "Printer", disabled: "false" },
      { ".id": "*3", address: "10.20.0.11", "mac-address": "AA:BB:CC:DD:EE:04", disabled: "true" },
      { ".id": "*4", address: "2001:db8::5", "mac-address": "AA:BB:CC:DD:EE:05" },
      { ".id": "*5", address: "not an ip" },
    ]);
    expect(leases).toEqual([
      { address: "10.20.0.51", mac: "AA:BB:CC:DD:EE:02", hostName: "Ada-Phone", server: "dhcp-lan", status: "bound", dynamic: true, expiresAfter: "8m12s", comment: null },
      { address: "10.20.0.10", mac: "AA:BB:CC:DD:EE:03", hostName: null, server: "dhcp-lan", status: "waiting", dynamic: false, expiresAfter: null, comment: "Printer" },
    ]);
  });

  it("pool ranges: a-b, single addresses and prefixes; sizes and membership", () => {
    const r = parseRanges("10.20.0.10-10.20.0.254, 10.20.1.0/24,10.20.2.5, 10.20.3.9-10.20.3.1, junk");
    expect(rangesSize(r)).toBe(245 + 256 + 1);
    expect([inRanges(r, parseIp("10.20.0.10")!), inRanges(r, parseIp("10.20.0.9")!), inRanges(r, parseIp("10.20.1.255")!), inRanges(r, parseIp("10.20.2.5")!), inRanges(r, parseIp("10.20.3.5")!)]).toEqual([true, false, true, true, false]);
  });

  it("pools: size from the ranges, in use from /ip/pool/used, next pool", () => {
    const pools = parsePools(
      [{ ".id": "*1", name: "dhcp_pool1", ranges: "192.168.88.10-192.168.88.254", "next-pool": "none" }, { ".id": "*2", name: "pppoe", ranges: "100.64.0.0/22", "next-pool": "pppoe-2" }, { ".id": "*3", name: "", ranges: "1.1.1.1" }],
      [{ pool: "dhcp_pool1", address: "192.168.88.10", owner: "dhcp-lan" }, { pool: "dhcp_pool1", address: "192.168.88.11" }, { pool: "pppoe", address: "100.64.0.5", owner: "ppp", info: "ada" }],
    );
    expect(pools).toEqual([
      { name: "dhcp_pool1", ranges: "192.168.88.10-192.168.88.254", size: 245, used: 2, nextPool: null },
      { name: "pppoe", ranges: "100.64.0.0/22", size: 1024, used: 1, nextPool: "pppoe-2" },
    ]);
  });
});
