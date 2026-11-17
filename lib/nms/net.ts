/**
 * IPv4 addresses and CIDR ranges for the NMS "allowed management networks"
 * check: the poller only contacts addresses inside ranges an administrator
 * has listed, so the device list cannot be used to probe other networks.
 * IPv6 management addresses are not supported yet.
 */

const OCTET = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** The address as a 32-bit unsigned number, or null if it is not a dotted IPv4 address. */
export function parseIpv4(value: string): number | null {
  const parts = value.trim().split(".");
  if (parts.length !== 4 || !parts.every((part) => OCTET.test(part))) return null;
  return parts.reduce((total, part) => total * 256 + Number(part), 0);
}

export type Cidr = { text: string; network: number; prefix: number };

/** Parses "10.20.0.0/16" (or a single address, as /32). The host bits are cleared. */
export function parseCidr(value: string): Cidr | null {
  const [address, prefixText, extra] = value.trim().split("/");
  if (extra !== undefined) return null;
  const ip = parseIpv4(address ?? "");
  const prefix = prefixText === undefined ? 32 : /^\d{1,2}$/.test(prefixText) ? Number(prefixText) : NaN;
  if (ip === null || !(prefix >= 0 && prefix <= 32)) return null;
  const network = prefix === 0 ? 0 : Math.floor(ip / 2 ** (32 - prefix)) * 2 ** (32 - prefix);
  return { text: `${formatIpv4(network)}/${prefix}`, network, prefix };
}

export function formatIpv4(value: number) {
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");
}

export function cidrContains(cidr: Cidr, ip: number) {
  const size = 2 ** (32 - cidr.prefix);
  return ip >= cidr.network && ip < cidr.network + size;
}

/** True when the address is inside at least one of the ranges. */
export function isAllowedAddress(address: string, ranges: string[]) {
  const ip = parseIpv4(address);
  if (ip === null) return false;
  return ranges.some((range) => {
    const cidr = parseCidr(range);
    return cidr !== null && cidrContains(cidr, ip);
  });
}
