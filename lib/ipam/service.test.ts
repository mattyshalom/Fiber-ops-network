import { describe, expect, it } from "vitest";
import { parseIp } from "@/lib/ipam/ip";
import { findProblems, prefixTree, search, vlanFromName, type Used } from "@/lib/ipam/service";

const now = new Date("2026-11-30T12:00:00Z");
const u = (address: string, source: Used["source"], extra: Partial<Used> = {}): Used => ({ address, ip: parseIp(address)!, source, holder: extra.holder ?? source, at: now, ...extra });
const p = (cidr: string, use = "OTHER", id = cidr) => ({ id, cidr, use, description: null, siteAssetId: null, vlanId: null, gateway: null, asn: null, announced: false });
const ada = { id: "ada", accountRef: "IFB1", name: "Ada" };
const bayo = { id: "bayo", accountRef: "IFB2", name: "Bayo" };

describe("IPAM", () => {
  it("nests prefixes and counts the addresses in use", () => {
    const tree = prefixTree([p("10.0.0.0/8"), p("10.20.0.0/24", "PPPOE_POOL"), p("10.20.0.0/16")], [u("10.20.0.5", "SESSION"), u("10.20.0.5", "ARP"), u("10.20.1.1", "INTERFACE"), u("192.168.1.1", "ARP")]);
    expect(tree.map((t) => [t.cidr, t.depth, t.parentId, t.used, t.usable])).toEqual([
      ["10.0.0.0/8", 0, null, 2, 16777214], ["10.20.0.0/16", 1, "10.0.0.0/8", 2, 65534], ["10.20.0.0/24", 2, "10.20.0.0/16", 1, 254],
    ]);
    expect(tree[2]).toMatchObject({ pool: true, class: "PRIVATE", utilization: 0.4 });
  });

  it("finds conflicts: two customers, two devices, two MACs, static inside a pool, reserved in use, outside every prefix, nearly full", () => {
    const prefixes = [p("10.20.0.0/30", "PPPOE_POOL"), p("102.89.0.0/29", "CUSTOMER_STATIC")];
    const used = [
      u("102.89.0.2", "SUBSCRIPTION", { customer: ada, holder: "IFB1 · Ada" }), u("102.89.0.2", "SESSION", { customer: bayo, online: true }),
      u("10.20.0.1", "INTERFACE", { device: { id: "r1", name: "core" } }), u("10.20.0.1", "INTERFACE", { device: { id: "r2", name: "edge" } }),
      u("10.20.0.2", "ARP", { mac: "AA:AA:AA:AA:AA:01" }), u("10.20.0.2", "ARP", { mac: "AA:AA:AA:AA:AA:02" }),
      u("10.20.0.2", "ASSIGNMENT", { kind: "STATIC", holder: "CCTV" }),
      u("102.89.0.3", "ASSIGNMENT", { kind: "RESERVED" }), u("102.89.0.3", "ARP", { mac: "BB:BB:BB:BB:BB:01" }),
      u("8.8.8.8", "ASSIGNMENT", { kind: "STATIC", holder: "test" }),
    ];
    const kinds = findProblems(prefixes, used, now).map((x) => `${x.kind} ${x.address ?? x.cidr}`);
    expect(kinds).toEqual(expect.arrayContaining([
      "TWO_CUSTOMERS 102.89.0.2", "TWO_DEVICES 10.20.0.1", "TWO_MACS 10.20.0.2", "STATIC_IN_POOL 10.20.0.2",
      "RESERVED_IN_USE 102.89.0.3", "OUTSIDE_PREFIX 8.8.8.8", "NEARLY_FULL 10.20.0.0/30",
    ]));
    // An old session for another customer is history, not a conflict.
    expect(findProblems(prefixes, [u("102.89.0.4", "SUBSCRIPTION", { customer: ada }), u("102.89.0.4", "SESSION", { customer: bayo, online: false })], now).filter((x) => x.kind === "TWO_CUSTOMERS")).toEqual([]);
  });

  it("searches by address, network or text", () => {
    const used = [u("10.20.0.5", "SESSION", { customer: ada, holder: "IFB1 · Ada (ada-pppoe)" }), u("10.30.0.1", "INTERFACE", { holder: "core · vlan300" })];
    expect(search(used, [p("10.20.0.0/16")], "10.20.0.5")).toMatchObject({ within: ["10.20.0.0/16"], results: [{ source: "SESSION" }] });
    expect(search(used, [], "10.30.0.0/16").results.map((r) => r.address)).toEqual(["10.30.0.1"]);
    expect(search(used, [], "ada").results.map((r) => r.address)).toEqual(["10.20.0.5"]);
  });

  it("reads VLAN numbers from interface names", () => {
    expect(["vlan100", "VLAN-200", "ether1.300", "sfp-sfpplus1.4094", "ether2-UPLINK-VIA-PROLINE", "GPON0/1", "vlan5000"].map(vlanFromName)).toEqual([100, 200, 300, 4094, null, null, null]);
  });
});
