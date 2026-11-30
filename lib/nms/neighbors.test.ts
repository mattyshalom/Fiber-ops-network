import { describe, expect, it } from "vitest";
import { BGP_COLUMNS as B, OSPF_COLUMNS as O, neighborUp, parseBgp, parseOspf } from "@/lib/nms/neighbors";
import { hostResourcesFrom, pseudoDisk, type Raw } from "@/lib/nms/snmp";
import { decodeTrap, trapAction } from "@/lib/nms/traps";

const rows = <K extends string | number>(data: Record<K, Record<number, unknown>>) => new Map(Object.entries(data).map(([i, cols]) => [i, new Map(Object.entries(cols as Record<string, unknown>).map(([c, v]) => [Number(c), v]))]));

describe("BGP and OSPF neighbours (standard MIBs)", () => {
  it("reads BGP peers: state, admin stop, remote AS, time established, last error", () => {
    const peers = parseBgp(rows({
      "203.0.113.1": { [B.state]: 6, [B.admin]: 2, [B.remoteAddr]: "203.0.113.1", [B.remoteAs]: 64500, [B.established]: 86_400, [B.lastError]: Buffer.from([0, 0]) },
      "10.0.0.2": { [B.state]: 3, [B.admin]: 2, [B.remoteAddr]: Buffer.from([10, 0, 0, 2]), [B.remoteAs]: 65001, [B.lastError]: Buffer.from([6, 2]) },
      "10.0.0.3": { [B.state]: 1, [B.admin]: 1, [B.remoteAs]: 65002 },
    }));
    expect(peers).toEqual([
      { protocol: "BGP", peer: "203.0.113.1", state: "established", remoteAs: BigInt(64500), routerId: null, adminDown: false, establishedSec: 86_400, lastError: null },
      { protocol: "BGP", peer: "10.0.0.2", state: "active", remoteAs: BigInt(65001), routerId: null, adminDown: false, establishedSec: null, lastError: "code 6/2" },
      { protocol: "BGP", peer: "10.0.0.3", state: "idle", remoteAs: BigInt(65002), routerId: null, adminDown: true, establishedSec: null, lastError: null },
    ]);
    expect(peers.map(neighborUp)).toEqual([true, false, false]);
  });

  it("reads OSPF neighbours; 2-Way and better count as up", () => {
    const n = parseOspf(rows({ "10.10.0.2.0": { [O.address]: "10.10.0.2", [O.routerId]: "2.2.2.2", [O.state]: 8 }, "10.10.0.3.0": { [O.routerId]: "3.3.3.3", [O.state]: 4 }, "10.10.0.4.0": { [O.state]: 3 } }));
    expect(n.map((x) => [x.peer, x.routerId, x.state, neighborUp(x)])).toEqual([["10.10.0.2", "2.2.2.2", "full", true], ["10.10.0.3", "3.3.3.3", "twoWay", true], ["10.10.0.4", null, "init", false]]);
  });
});

describe("server disks (HOST-RESOURCES-MIB)", () => {
  const FIXED = "1.3.6.1.2.1.25.2.1.4"; const RAM = "1.3.6.1.2.1.25.2.1.2";
  const storage = new Map<number, Map<number, Raw>>([
    [1, new Map<number, Raw>([[2, RAM], [3, "Physical memory"], [4, 1024], [5, 8_000_000], [6, 2_000_000]])],
    [31, new Map<number, Raw>([[2, FIXED], [3, "/"], [4, 4096], [5, 10_000_000], [6, 4_000_000]])],
    [36, new Map<number, Raw>([[2, FIXED], [3, "/var"], [4, 4096], [5, 5_000_000], [6, 4_700_000]])],
    [40, new Map<number, Raw>([[2, FIXED], [3, "/snap/core22/1380"], [4, 4096], [5, 18_000], [6, 18_000]])],
    [41, new Map<number, Raw>([[2, FIXED], [3, "/run"], [4, 4096], [5, 100_000], [6, 1_000]])],
  ]);
  it("lists each real disk, fullest first, and reports the fullest as the disk use; snap images and /run are not disks", () => {
    const r = hostResourcesFrom([10, 30], storage);
    expect(r.disks.map((d) => [d.name, d.usedPct])).toEqual([["/var", 94], ["/", 40]]);
    expect(r).toMatchObject({ diskPct: 94, memoryPct: 25, cpuPct: 20, cpuMaxPct: 30 });
    expect(pseudoDisk("/var/lib/docker/overlay2/abc/merged")).toBe(true);
    expect(pseudoDisk("C:\\ Label:  Serial Number 1234")).toBe(false);
  });
});

describe("SNMP traps", () => {
  const v2 = (trapOid: string, extra: Array<{ oid: string; value: unknown }> = []) => ({ type: 167, community: "c", varbinds: [{ oid: "1.3.6.1.2.1.1.3.0", value: 1234 }, { oid: "1.3.6.1.6.3.1.1.4.1.0", value: trapOid }, ...extra] });
  it("decodes SNMPv2 traps from snmpTrapOID, and SNMPv1 traps as RFC 3584 says", () => {
    expect(decodeTrap(v2("1.3.6.1.6.3.1.1.5.3", [{ oid: "1.3.6.1.2.1.2.2.1.1.5", value: 5 }, { oid: "1.3.6.1.2.1.31.1.1.1.1.5", value: Buffer.from("ether5") }]))).toEqual({
      trapOid: "1.3.6.1.6.3.1.1.5.3", name: "linkDown", varbinds: [{ oid: "1.3.6.1.2.1.2.2.1.1.5", value: "5" }, { oid: "1.3.6.1.2.1.31.1.1.1.1.5", value: "ether5" }] });
    expect(decodeTrap({ type: 164, community: "c", enterprise: "1.3.6.1.4.1.37950", generic: 6, specific: 17, varbinds: [] }).trapOid).toBe("1.3.6.1.4.1.37950.0.17");
    expect(decodeTrap({ type: 164, community: "c", enterprise: "1.3.6.1.4.1.14988", generic: 2, specific: 0, varbinds: [] })).toMatchObject({ trapOid: "1.3.6.1.6.3.1.1.5.3", name: "linkDown" });
    expect(decodeTrap({ type: 167, varbinds: [{ oid: "1.3.6.1.6.3.1.1.4.1.0", value: "x" }, { oid: "1.2", value: Buffer.from([0, 255]) }] }).varbinds[0].value).toBe("00ff");
  });

  it("decides what to read: an OLT's ONUs, a router's neighbours, or the device", () => {
    expect(trapAction("OLT", decodeTrap(v2("1.3.6.1.4.1.37950.0.17")))).toBe("ONTS");
    expect(trapAction("ROUTER", decodeTrap(v2("1.3.6.1.2.1.15.0.2")))).toBe("NEIGHBORS");
    expect(trapAction("ROUTER", decodeTrap(v2("1.3.6.1.6.3.1.1.5.3")))).toBe("POLL");
    expect(trapAction("SWITCH", decodeTrap(v2("1.3.6.1.6.3.1.1.5.5")))).toBe("NONE");
  });
});
