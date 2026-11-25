import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialHint, decryptCredentials, encryptCredentials, snmpCredentialsSchema } from "@/lib/nms/credentials";
import { parseDeviceCsv } from "@/lib/nms/import";
import { classifyMedia } from "@/lib/nms/media";
import { cidrContains, isAllowedAddress, parseCidr, parseIpv4 } from "@/lib/nms/net";
import { parsePingBurst, parsePingOutput } from "@/lib/nms/ping";
import { nmsSettingsSchema, readNmsSettings } from "@/lib/nms/settings";
import { asCounter, asText } from "@/lib/nms/snmp";
import { counterRate, interfaceRates, nextDeviceState, nextPollDelaySec } from "@/lib/nms/state";

describe("management network checks", () => {
  it("parses IPv4 addresses strictly", () => {
    expect(parseIpv4("10.20.0.1")).toBe(10 * 2 ** 24 + 20 * 2 ** 16 + 1);
    for (const bad of ["10.20.0", "10.20.0.256", "010.1.1.1", "a.b.c.d", "10.20.0.1/24", "", "::1"]) expect(parseIpv4(bad)).toBeNull();
  });

  it("normalizes CIDR ranges and tests membership at the edges", () => {
    const cidr = parseCidr("10.20.5.9/16")!;
    expect(cidr.text).toBe("10.20.0.0/16");
    expect(cidrContains(cidr, parseIpv4("10.20.0.0")!)).toBe(true);
    expect(cidrContains(cidr, parseIpv4("10.20.255.255")!)).toBe(true);
    expect(cidrContains(cidr, parseIpv4("10.21.0.0")!)).toBe(false);
    expect(parseCidr("192.168.1.7")!.text).toBe("192.168.1.7/32");
    expect(parseCidr("0.0.0.0/0")!.text).toBe("0.0.0.0/0");
    for (const bad of ["10.0.0.0/33", "10.0.0.0/x", "10.0.0/8", "10.0.0.0/8/1"]) expect(parseCidr(bad)).toBeNull();
  });

  it("allows only addresses inside a listed network", () => {
    expect(isAllowedAddress("10.20.1.1", ["10.20.0.0/16"])).toBe(true);
    expect(isAllowedAddress("10.30.1.1", ["10.20.0.0/16", "192.168.0.0/24"])).toBe(false);
    expect(isAllowedAddress("10.20.1.1", [])).toBe(false);
    expect(isAllowedAddress("not-an-ip", ["0.0.0.0/0"])).toBe(false);
  });

  it("validates settings: real networks, no wider than /8, duplicates removed", () => {
    expect(nmsSettingsSchema.parse({ allowedNetworks: ["10.20.0.0/16", "10.20.9.9/16", "127.0.0.0/8"] }).allowedNetworks).toEqual(["10.20.0.0/16", "127.0.0.0/8"]);
    expect(nmsSettingsSchema.safeParse({ allowedNetworks: ["0.0.0.0/0"] }).success).toBe(false);
    expect(nmsSettingsSchema.safeParse({ allowedNetworks: ["10.20.0.0/40"] }).success).toBe(false);
    expect(readNmsSettings({ other: true })).toEqual({ allowedNetworks: [] });
    expect(readNmsSettings({ nms: { allowedNetworks: ["junk"] } })).toEqual({ allowedNetworks: [] });
  });
});

describe("device state", () => {
  const base = { snmpConfigured: true, pingEnabled: true, previous: "UP" as const, failureCount: 0 };

  it("is UP when SNMP answers, or ping answers on a ping-only device", () => {
    expect(nextDeviceState({ ...base, pingOk: false, snmpOk: true }).state).toBe("UP");
    expect(nextDeviceState({ ...base, snmpConfigured: false, pingOk: true, snmpOk: null }).state).toBe("UP");
  });

  it("needs two failed polls in a row before reporting DOWN", () => {
    const first = nextDeviceState({ ...base, pingOk: false, snmpOk: false });
    expect(first).toMatchObject({ state: "UP", failureCount: 1 });
    expect(nextPollDelaySec(60, first.failureCount)).toBe(20);
    const second = nextDeviceState({ ...base, pingOk: false, snmpOk: false, failureCount: first.failureCount });
    expect(second).toMatchObject({ state: "DOWN", failureCount: 2, reason: "No reply to ping or SNMP." });
    expect(nextPollDelaySec(60, second.failureCount)).toBe(60);
  });

  it("reports DEGRADED when ping answers but SNMP does not", () => {
    const result = nextDeviceState({ ...base, pingOk: true, snmpOk: false, failureCount: 1 });
    expect(result.state).toBe("DEGRADED");
    expect(result.reason).toMatch(/ping but not SNMP/);
  });

  it("recovers to UP at once and resets the failure count", () => {
    expect(nextDeviceState({ ...base, previous: "DOWN", failureCount: 7, pingOk: true, snmpOk: true })).toEqual({ state: "UP", failureCount: 0, reason: null });
  });
});

describe("interface rates", () => {
  it("computes bits per second from octet counters, across a 64-bit wrap", () => {
    expect(counterRate("1000", "2000", 10, 64, false)).toBe(100);
    const max = (BigInt(2) ** BigInt(64) - BigInt(100)).toString();
    expect(counterRate(max, "900", 10, 64, false)).toBe(100);
    expect(counterRate("4294967000", "704", 4, 32, false)).toBe(250);
  });

  it("gives no rate after a reboot, with no elapsed time, or for an implausible wrap", () => {
    expect(counterRate("1000", "2000", 10, 64, true)).toBeNull();
    expect(counterRate("1000", "2000", 0, 64, false)).toBeNull();
    // 3e9 → 10 on a 32-bit counter is a real wrap (≈172 Mb/s over 60 s) …
    expect(counterRate("3000000000", "10", 60, 32, false)).toBeCloseTo(1_294_967_306 / 60);
    // … but a small step backwards means the counters were cleared, not wrapped.
    expect(counterRate("1000", "50", 60, 32, false)).toBeNull();
  });

  it("returns bits per second and errors per minute; nothing on the first reading", () => {
    const previous = { at: 0, uptime: 100, in: "0", out: "0", inErr: "0", outErr: "0", bits: 64 as const };
    const current = { at: 60_000, uptime: 160, in: "750000000", out: "75000000", inErr: "3", outErr: "0", bits: 64 as const };
    expect(interfaceRates(previous, current)).toEqual({ inBps: 100_000_000, outBps: 10_000_000, inErrorsPerMin: 3, outErrorsPerMin: 0 });
    expect(interfaceRates(null, current).inBps).toBeNull();
    expect(interfaceRates({ ...previous, uptime: 500 }, current).inBps).toBeNull();
    expect(interfaceRates({ ...previous, bits: 32 }, current).inBps).toBeNull();
  });
});

describe("SNMP value decoding", () => {
  it("reads text and counters as net-snmp returns them", () => {
    expect(asText(Buffer.from("ge-0/0/1\0\0"))).toBe("ge-0/0/1");
    expect(asText(Buffer.from(""))).toBeNull();
    const c64 = Buffer.alloc(8);
    c64.writeBigUInt64BE(BigInt("18446744073709551000"));
    expect(asCounter(c64)).toBe("18446744073709551000");
    expect(asCounter(Buffer.from([0x01, 0x00]))).toBe("256");
    expect(asCounter(4294967295)).toBe("4294967295");
    expect(asCounter(null)).toBeUndefined();
  });
});

describe("ping output", () => {
  it("reads replies from Linux, busybox and Windows ping", () => {
    expect(parsePingOutput("64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=0.412 ms")).toEqual({ ok: true, rttMs: 0.412 });
    expect(parsePingOutput("64 bytes from 10.0.0.1: seq=0 ttl=64 time=1.205 ms")).toEqual({ ok: true, rttMs: 1.205 });
    expect(parsePingOutput("Reply from 10.0.0.1: bytes=32 time=3ms TTL=64")).toEqual({ ok: true, rttMs: 3 });
    expect(parsePingOutput("Reply from 10.0.0.1: bytes=32 time<1ms TTL=128")).toEqual({ ok: true, rttMs: 0.5 });
  });

  it("reads a burst: loss, average round trip and jitter (docs/p12-noc.md N1)", () => {
    const linux = ["PING 10.0.0.1 (10.0.0.1) 56(84) bytes of data.",
      "64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=10.0 ms", "64 bytes from 10.0.0.1: icmp_seq=2 ttl=64 time=14.0 ms",
      "64 bytes from 10.0.0.1: icmp_seq=4 ttl=64 time=12.0 ms", "", "4 packets transmitted, 3 received, 25% packet loss, time 3004ms"].join("\n");
    expect(parsePingBurst(linux, 4)).toEqual({ ok: true, rttMs: 12, sent: 4, received: 3, lossPct: 25, jitterMs: 3 });
    const windows = ["Reply from 10.0.0.1: bytes=32 time<1ms TTL=64", "Request timed out.", "Reply from 10.0.0.254: Destination host unreachable.", "Reply from 10.0.0.1: bytes=32 time=2ms TTL=64"].join("\r\n");
    expect(parsePingBurst(windows, 4)).toEqual({ ok: true, rttMs: 1.25, sent: 4, received: 2, lossPct: 50, jitterMs: 1.5 });
    expect(parsePingBurst("Request timed out.", 4)).toEqual({ ok: false, rttMs: null, sent: 4, received: 0, lossPct: 100, jitterMs: null });
    expect(parsePingBurst("64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=3 ms", 1)).toEqual({ ok: true, rttMs: 3, sent: 1, received: 1, lossPct: 0, jitterMs: null });
  });

  it("treats unreachable and timeouts as failures (Windows exits 0 for unreachable)", () => {
    expect(parsePingOutput("Reply from 10.0.0.254: Destination host unreachable.").ok).toBe(false);
    expect(parsePingOutput("Request timed out.").ok).toBe(false);
    expect(parsePingOutput("1 packets transmitted, 0 received, 100% packet loss").ok).toBe(false);
  });
});

describe("SNMP credentials", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("validates v2c and v3 combinations", () => {
    expect(snmpCredentialsSchema.safeParse({ version: "V2C", community: "" }).success).toBe(false);
    expect(snmpCredentialsSchema.safeParse({ version: "V3", username: "nms", securityLevel: "authPriv", authProtocol: "sha256", authKey: "12345678" }).success).toBe(false);
    expect(snmpCredentialsSchema.safeParse({ version: "V3", username: "nms", securityLevel: "authPriv", authProtocol: "sha256", authKey: "12345678", privProtocol: "aes", privKey: "abcdefgh" }).success).toBe(true);
    expect(snmpCredentialsSchema.safeParse({ version: "V3", username: "nms", securityLevel: "authNoPriv", authProtocol: "sha", authKey: "short" }).success).toBe(false);
  });

  it("encrypts round trip and shows only a hint", () => {
    vi.stubEnv("WEBHOOK_SECRET_KEY", Buffer.alloc(32, 9).toString("base64"));
    const credentials = { version: "V2C" as const, community: "s3cret-community" };
    const stored = encryptCredentials(credentials);
    expect(stored).not.toContain("s3cret");
    expect(decryptCredentials(stored)).toEqual(credentials);
    expect(credentialHint(credentials)).toBe("v2c community ••••ty");
    expect(credentialHint({ version: "V3", username: "nms-ro", securityLevel: "authPriv" })).toBe("v3 user nms-ro (authPriv)");
  });
});

describe("device CSV import", () => {
  const header = "name,kind,ip,ping,snmp,community,snmp_port,v3_user,v3_level,v3_auth_protocol,v3_auth_key,v3_priv_protocol,v3_priv_key,vendor,model,site,parent,poll_seconds";

  it("reads valid rows with defaults", () => {
    const { devices, issues } = parseDeviceCsv(`${header}\ncore-1,router,10.20.0.1,,v2c,pub-ro,,,,,,,,MikroTik,CCR,POP-1,,\nsw-1,Switch,10.20.0.2,no,v3,,,nms,authPriv,sha256,authkey123,aes,privkey123,,,,core-1,120\n`);
    expect(issues).toEqual([]);
    expect(devices[0]).toMatchObject({ name: "core-1", kind: "ROUTER", pingEnabled: true, snmpPort: 161, pollIntervalSec: 60, siteCode: "POP-1", snmp: { version: "V2C", community: "pub-ro" } });
    expect(devices[1]).toMatchObject({ kind: "SWITCH", pingEnabled: false, parentName: "core-1", pollIntervalSec: 120, snmp: { version: "V3", username: "nms" } });
  });

  it("reports every bad row with its spreadsheet row number", () => {
    const { issues } = parseDeviceCsv([
      "name,kind,ip,ping,snmp,community",
      "a,router,10.0.0.1,yes,none,",
      "b,firewall,10.0.0.2,yes,none,",
      "c,switch,10.0.0.300,yes,none,",
      "a,switch,10.0.0.4,yes,none,",
      "d,switch,10.0.0.1,yes,none,",
      "e,switch,10.0.0.6,maybe,none,",
      "f,switch,10.0.0.7,yes,v2c,",
      "g,switch,10.0.0.8,no,none,",
    ].join("\n"));
    expect(issues.map((i) => i.row)).toEqual([3, 4, 5, 6, 7, 8, 9]);
    expect(issues[0].message).toMatch(/kind must be router, switch, olt or other/);
    expect(issues[2].message).toMatch(/also used on row 2/);
    expect(issues[6].message).toMatch(/ping, SNMP or both/);
  });

  it("rejects unknown or missing columns", () => {
    expect(parseDeviceCsv("name,kind,address\nx,router,10.0.0.1").issues[0].message).toMatch(/Unknown column/);
    expect(parseDeviceCsv("name,kind\nx,router").issues[0].message).toMatch(/"ip" column is required/);
  });
});

describe("port type detection", () => {
  const c = (name: string, ifType: number | null = 6, mauTypeOid: string | null = null) => classifyMedia({ name, ifType, mauTypeOid });

  it("reads MikroTik CCR port names", () => {
    expect(c("sfp-sfpplus1")).toEqual({ media: "OPTICAL", source: "NAME", detail: "SFP slot" });
    expect(c("sfp28-2")).toMatchObject({ media: "OPTICAL", source: "NAME" });
    expect(c("qsfp28-1-1")).toMatchObject({ media: "OPTICAL" });
    expect(c("ether1")).toEqual({ media: "ELECTRICAL", source: "NAME", detail: "Copper port" });
    expect(c("vlan100", 135)).toEqual({ media: "VIRTUAL", source: "IF_TYPE", detail: "VLAN" });
    expect(c("bridge1", 6)).toMatchObject({ media: "VIRTUAL", source: "NAME" });
    expect(c("pppoe-out1", 23)).toMatchObject({ media: "VIRTUAL" });
  });

  it("prefers the transceiver type over the port name", () => {
    // A copper 10GBASE-T module is still in an "sfp" slot; MAU-MIB says 1000BASE-T here.
    expect(c("sfp-sfpplus3", 6, "1.3.6.1.2.1.26.4.30")).toEqual({ media: "ELECTRICAL", source: "TRANSCEIVER", detail: "1000BASE-T" });
    expect(c("ge-0/0/1", 6, "1.3.6.1.2.1.26.4.35")).toEqual({ media: "OPTICAL", source: "TRANSCEIVER", detail: "10GBASE-LR" });
  });

  it("does not decide from medium-neutral transceiver types", () => {
    expect(c("xe-0/0/0", 6, "1.3.6.1.2.1.26.4.33")).toEqual({ media: "UNKNOWN", source: "TRANSCEIVER", detail: "10GBASE-R" });
    expect(c("sfp-sfpplus1", 6, "1.3.6.1.2.1.26.4.21")).toEqual({ media: "OPTICAL", source: "NAME", detail: "SFP slot · 1000BASE-X" });
    expect(c("x", 6, "1.3.6.1.2.1.26.4.999")).toEqual({ media: "UNKNOWN", source: null, detail: null });
  });

  it("uses the standard interface type for PON, fibre Ethernet and virtual interfaces", () => {
    expect(c("0/1/0", 250)).toEqual({ media: "OPTICAL", source: "IF_TYPE", detail: "GPON" });
    expect(c("Fa0/1", 69)).toMatchObject({ media: "OPTICAL", detail: "100BASE-FX" });
    expect(c("Loopback0", 24)).toMatchObject({ media: "VIRTUAL", detail: "Loopback" });
    expect(c("gpon-0/1/3")).toMatchObject({ media: "OPTICAL", detail: "PON port" });
  });

  it("leaves plain Ethernet names undecided rather than guessing", () => {
    for (const name of ["GigabitEthernet0/0/1", "XGigabitEthernet0/0/2", "xe-0/0/0", "uplink-0/9/0", "eth0"]) expect(c(name).media).toBe("UNKNOWN");
  });
});

describe("port speed (implausible speeds are unknown)", () => {
  it("keeps real speeds and drops vendor nonsense under 1 Mb/s", async () => {
    const { plausibleSpeed } = await import("@/lib/nms/snmp");
    expect(plausibleSpeed(1000)).toBe(1000);
    expect(plausibleSpeed(2)).toBe(2);
    expect(plausibleSpeed(0.000005)).toBeNull(); // VSOL GPON port reported as 5 b/s
    expect(plausibleSpeed(0)).toBeNull();
    expect(plausibleSpeed(null)).toBeNull();
  });
});
