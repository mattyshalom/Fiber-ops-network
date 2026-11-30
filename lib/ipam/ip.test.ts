import { describe, expect, it } from "vitest";
import { classify, containsIp, containsPrefix, formatIp, maskLength, overlaps, parseIp, parsePrefix, prefixOf, prefixSize, usableCount } from "@/lib/ipam/ip";

describe("IP addresses", () => {
  it("parses and formats IPv4 and IPv6 (RFC 5952 form)", () => {
    expect(formatIp(parseIp("10.20.0.1")!)).toBe("10.20.0.1");
    expect(parseIp("256.1.1.1")).toBeNull();
    expect(formatIp(parseIp("2001:0DB8:0000:0000:0000:0000:0000:0001")!)).toBe("2001:db8::1");
    expect(formatIp(parseIp("2001:db8:0:0:1:0:0:1")!)).toBe("2001:db8::1:0:0:1");
    expect(formatIp(parseIp("::")!)).toBe("::");
    expect(formatIp(parseIp("::ffff:10.0.0.1")!)).toBe("::ffff:a00:1");
    expect(parseIp("2001:db8::1::2")).toBeNull();
    expect(parseIp("hello")).toBeNull();
  });

  it("parses prefixes, refuses host bits, and computes sizes", () => {
    expect(parsePrefix("10.20.0.0/16")?.text).toBe("10.20.0.0/16");
    expect(parsePrefix("10.20.0.1/16")).toBeNull();
    expect(parsePrefix("2001:db8::/32")?.text).toBe("2001:db8::/32");
    expect(parsePrefix("10.0.0.0/33")).toBeNull();
    expect(Number(usableCount(parsePrefix("192.168.1.0/24")!))).toBe(254);
    expect(Number(usableCount(parsePrefix("10.0.0.0/31")!))).toBe(2);
    expect(prefixSize(parsePrefix("2001:db8::/64")!)).toBe(BigInt(2) ** BigInt(64));
  });

  it("containment and overlap", () => {
    const big = parsePrefix("10.0.0.0/8")!; const small = parsePrefix("10.20.0.0/16")!; const other = parsePrefix("192.168.0.0/16")!;
    expect(containsPrefix(big, small)).toBe(true);
    expect(containsPrefix(small, big)).toBe(false);
    expect(overlaps(small, big)).toBe(true);
    expect(overlaps(small, other)).toBe(false);
    expect(containsIp(small, parseIp("10.20.5.5")!)).toBe(true);
    expect(containsIp(small, parseIp("2001:db8::1")!)).toBe(false);
  });

  it("interface masks and the network an address sits in", () => {
    expect(maskLength("255.255.255.252")).toBe(30);
    expect(maskLength("255.255.255.255")).toBe(32);
    expect(maskLength("255.0.255.0")).toBeNull();
    expect(prefixOf(parseIp("10.0.0.5")!, 30).text).toBe("10.0.0.4/30");
  });

  it("classifies public, private and CGNAT space", () => {
    expect(classify(parseIp("102.89.1.1")!)).toBe("PUBLIC");
    expect(classify(parseIp("192.168.8.200")!)).toBe("PRIVATE");
    expect(classify(parsePrefix("100.64.0.0/16")!)).toBe("CGNAT");
    expect(classify(parsePrefix("10.0.0.0/7")!)).toBe("PUBLIC"); // wider than the private range
    expect(classify(parseIp("fd00::1")!)).toBe("UNIQUE_LOCAL");
  });
});
