/**
 * IPv4 and IPv6 addresses and prefixes for IP address management (docs/p13 T6). Pure; unit-tested.
 * Values are BigInt so both families use the same arithmetic.
 */

export type Family = 4 | 6;
export type Ip = { family: Family; value: bigint };
export type Prefix = { family: Family; network: bigint; length: number; text: string };

const BITS: Record<Family, number> = { 4: 32, 6: 128 };

export function parseIp(text: string): Ip | null {
  const t = text.trim();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(t)) {
    const parts = t.split(".").map(Number);
    if (parts.some((p) => p > 255)) return null;
    return { family: 4, value: parts.reduce((acc, p) => (acc << BigInt(8)) + BigInt(p), BigInt(0)) };
  }
  if (!t.includes(":") || !/^[0-9a-f:.]+$/i.test(t)) return null;
  // IPv6, with :: and an optional dotted IPv4 tail (::ffff:10.0.0.1).
  let s = t.toLowerCase();
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const ip = parseIp(v4[1]);
    if (!ip) return null;
    s = s.slice(0, -v4[1].length) + `${(ip.value >> BigInt(16)).toString(16)}:${(ip.value & BigInt(0xffff)).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? left.length !== 8 : missing < 1) return null;
  const groups = [...left, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...right];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return { family: 6, value: groups.reduce((acc, g) => (acc << BigInt(16)) + BigInt(parseInt(g, 16)), BigInt(0)) };
}

export function formatIp(ip: Ip): string {
  if (ip.family === 4) return [24, 16, 8, 0].map((s) => Number((ip.value >> BigInt(s)) & BigInt(255))).join(".");
  const groups = Array.from({ length: 8 }, (_, i) => Number((ip.value >> BigInt(112 - 16 * i)) & BigInt(0xffff)));
  // RFC 5952: the longest run (2+) of zero groups becomes ::.
  let best = -1, bestLen = 0;
  for (let i = 0; i < 8;) {
    if (groups[i] !== 0) { i++; continue; }
    let j = i; while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) { best = i; bestLen = j - i; }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (best < 0) return hex.join(":");
  return `${hex.slice(0, best).join(":")}::${hex.slice(best + bestLen).join(":")}`;
}

const mask = (family: Family, length: number) => {
  const bits = BITS[family];
  return length === 0 ? BigInt(0) : ((BigInt(1) << BigInt(bits)) - BigInt(1)) ^ ((BigInt(1) << BigInt(bits - length)) - BigInt(1));
};

/** "10.20.0.0/16" or "2001:db8::/32". A host address with bits beyond the length is refused (say which network you mean). */
export function parsePrefix(text: string): Prefix | null {
  const m = /^(.+)\/(\d{1,3})$/.exec(text.trim());
  if (!m) return null;
  const ip = parseIp(m[1]);
  const length = Number(m[2]);
  if (!ip || length > BITS[ip.family]) return null;
  const network = ip.value & mask(ip.family, length);
  if (network !== ip.value) return null;
  return { family: ip.family, network, length, text: `${formatIp({ family: ip.family, value: network })}/${length}` };
}

/** The network an interface address belongs to ("10.0.0.5" with mask "255.255.255.252" → 10.0.0.4/30). */
export function prefixOf(ip: Ip, length: number): Prefix {
  const network = ip.value & mask(ip.family, length);
  return { family: ip.family, network, length, text: `${formatIp({ family: ip.family, value: network })}/${length}` };
}
export function maskLength(netmask: string): number | null {
  const ip = parseIp(netmask);
  if (!ip || ip.family !== 4) return null;
  const bits = ip.value.toString(2).padStart(32, "0");
  return /^1*0*$/.test(bits) ? bits.indexOf("0") === -1 ? 32 : bits.indexOf("0") : null;
}

export const prefixSize = (p: Prefix) => BigInt(1) << BigInt(BITS[p.family] - p.length);
export const lastAddress = (p: Prefix) => p.network + prefixSize(p) - BigInt(1);
export const containsIp = (p: Prefix, ip: Ip) => p.family === ip.family && (ip.value & mask(p.family, p.length)) === p.network;
export const containsPrefix = (outer: Prefix, inner: Prefix) => outer.family === inner.family && outer.length <= inner.length && (inner.network & mask(outer.family, outer.length)) === outer.network;
export const overlaps = (a: Prefix, b: Prefix) => containsPrefix(a, b) || containsPrefix(b, a);

/** Addresses usable by hosts: IPv4 leaves out network and broadcast (except /31 and /32). */
export function usableCount(p: Prefix): bigint {
  const size = prefixSize(p);
  return p.family === 4 && p.length <= 30 ? size - BigInt(2) : size;
}

export type AddressClass = "PUBLIC" | "PRIVATE" | "CGNAT" | "LOOPBACK" | "LINK_LOCAL" | "MULTICAST" | "DOCUMENTATION" | "UNIQUE_LOCAL";
const RANGES: Array<[string, AddressClass]> = [
  ["10.0.0.0/8", "PRIVATE"], ["172.16.0.0/12", "PRIVATE"], ["192.168.0.0/16", "PRIVATE"], ["100.64.0.0/10", "CGNAT"],
  ["127.0.0.0/8", "LOOPBACK"], ["169.254.0.0/16", "LINK_LOCAL"], ["224.0.0.0/4", "MULTICAST"],
  ["192.0.2.0/24", "DOCUMENTATION"], ["198.51.100.0/24", "DOCUMENTATION"], ["203.0.113.0/24", "DOCUMENTATION"],
  ["::1/128", "LOOPBACK"], ["fe80::/10", "LINK_LOCAL"], ["fc00::/7", "UNIQUE_LOCAL"], ["ff00::/8", "MULTICAST"], ["2001:db8::/32", "DOCUMENTATION"],
];
const PARSED = RANGES.map(([t, c]) => [parsePrefix(t)!, c] as const);

/** Public, private (RFC 1918 / ULA), shared CGNAT space (100.64/10) and the rest. */
export function classify(x: Ip | Prefix): AddressClass {
  const asPrefix: Prefix = "length" in x ? x : { family: x.family, network: x.value, length: BITS[x.family], text: "" };
  for (const [range, c] of PARSED) if (containsPrefix(range, asPrefix)) return c;
  return "PUBLIC";
}

/** Sort key for addresses and prefixes (family, then numeric). */
export const ipKey = (family: Family, value: bigint) => `${family}:${value.toString(16).padStart(32, "0")}`;
