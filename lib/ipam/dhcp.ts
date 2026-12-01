import type { Prisma } from "@prisma/client";
import { formatIp, parseIp, parsePrefix, type Ip } from "@/lib/ipam/ip";
import { routerOsApi, routerOsGet, type RestApi } from "@/lib/nms/routeros-rest";
import { prisma } from "@/lib/prisma";

/**
 * DHCP leases and address pools from MikroTik routers, for IP address management (2026-12-01).
 * Not in SNMP, so read over the RouterOS REST API with the device's saved REST login (the one
 * configuration backups use). Reads only (GET):
 *   /ip/dhcp-server/lease   each lease: address, MAC, host name, server, bound / waiting, dynamic or static
 *   /ip/pool                each pool's ranges ("10.20.0.10-10.20.0.254,10.20.1.0/24")
 *   /ip/pool/used           what the router has handed out of each pool now (DHCP and PPP)
 * Leases become IP observations (source DHCP), replacing the device's previous ones after each
 * complete read (the router's list is the truth: an expired lease is gone). Pools are kept per
 * router with their size and use.
 */

export type Lease = { address: string; mac: string | null; hostName: string | null; server: string | null; status: string | null; dynamic: boolean; expiresAfter: string | null; comment: string | null };
export type Pool = { name: string; ranges: string; size: number; used: number; nextPool: string | null };

const MAX_LEASES = 50_000;
const yes = (v: unknown) => v === true || v === "true" || v === "yes";
const text = (v: unknown, max = 120) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const macOf = (v: unknown) => { const t = text(v, 40)?.toUpperCase().replace(/-/g, ":") ?? null; return t && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(t) ? t : null; };

/** The router's lease list → leases (disabled ones and IPv6 are left out; the address in use wins over the one configured). */
export function parseLeases(rows: Array<Record<string, unknown>>): Lease[] {
  const out: Lease[] = [];
  for (const r of rows.slice(0, MAX_LEASES)) {
    if (yes(r.disabled)) continue;
    const ip = parseIp(String(r["active-address"] || r.address || ""));
    if (!ip || ip.family !== 4) continue;
    out.push({
      address: formatIp(ip), mac: macOf(r["active-mac-address"] || r["mac-address"]), hostName: text(r["host-name"], 100), server: text(r["active-server"] || r.server, 60),
      status: text(r.status, 20), dynamic: yes(r.dynamic), expiresAfter: text(r["expires-after"], 30), comment: text(r.comment, 200),
    });
  }
  return out;
}

/** "a-b,c/24,d" → inclusive ranges. Unreadable parts are skipped. */
export function parseRanges(ranges: string): Array<{ from: Ip; to: Ip }> {
  const out: Array<{ from: Ip; to: Ip }> = [];
  for (const part of ranges.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (part.includes("/")) {
      const p = parsePrefix(part);
      if (p && p.family === 4) out.push({ from: { family: 4, value: p.network }, to: { family: 4, value: p.network + (BigInt(1) << BigInt(32 - p.length)) - BigInt(1) } });
      continue;
    }
    const [a, b] = part.split("-").map((s) => parseIp(s.trim()));
    if (a && a.family === 4 && (!b || (b.family === 4 && b.value >= a.value))) out.push({ from: a, to: b ?? a });
  }
  return out;
}

export const rangesSize = (ranges: Array<{ from: Ip; to: Ip }>) => ranges.reduce((n, r) => n + Number(r.to.value - r.from.value) + 1, 0);
export const inRanges = (ranges: Array<{ from: Ip; to: Ip }>, ip: Ip) => ranges.some((r) => ip.family === 4 && ip.value >= r.from.value && ip.value <= r.to.value);

/** The router's pools and what is handed out of each now. */
export function parsePools(pools: Array<Record<string, unknown>>, used: Array<Record<string, unknown>>): Pool[] {
  const count = new Map<string, number>();
  for (const u of used) { const name = text(u.pool, 60); if (name) count.set(name, (count.get(name) ?? 0) + 1); }
  return pools.flatMap((p) => {
    const name = text(p.name, 60); const ranges = text(p.ranges, 1000);
    if (!name || !ranges) return [];
    return [{ name, ranges, size: rangesSize(parseRanges(ranges)), used: count.get(name) ?? 0, nextPool: text(p["next-pool"], 60) && p["next-pool"] !== "none" ? text(p["next-pool"], 60) : null }];
  });
}

type Device = { id: string; organizationId: string; name: string; managementIp: string; cliProtocol: string | null; cliPort: number | null; cliCredentials: string | null };
export type Fetch = (api: RestApi, path: string) => Promise<Array<Record<string, string>>>;

/** One MikroTik: its leases and pools, stored. Throws with a message for people. */
export async function readDhcp(d: Device, fetcher: Fetch = routerOsGet, now = new Date()) {
  const api = routerOsApi(d);
  if (!api) throw new Error("Save a REST API login for this router first (Config backups → Login).");
  const leaseRows = await fetcher(api, "ip/dhcp-server/lease");
  const [poolRows, usedRows] = await Promise.all([fetcher(api, "ip/pool"), fetcher(api, "ip/pool/used").catch(() => [] as Array<Record<string, string>>)]);
  const leases = parseLeases(leaseRows);
  const pools = parsePools(poolRows, usedRows);
  await prisma.$transaction(async (tx) => {
    for (const l of leases) {
      const detail = { server: l.server, status: l.status, dynamic: l.dynamic, expiresAfter: l.expiresAfter, comment: l.comment } as Prisma.InputJsonValue;
      const data = { mac: l.mac, hostName: l.hostName, detail, lastSeenAt: now };
      await tx.ipObservation.upsert({
        where: { deviceId_source_address: { deviceId: d.id, source: "DHCP", address: l.address } },
        create: { organizationId: d.organizationId, deviceId: d.id, source: "DHCP", address: l.address, family: 4, firstSeenAt: now, ...data },
        update: data,
      });
    }
    // The router's list is complete: leases no longer on it are gone.
    await tx.ipObservation.deleteMany({ where: { deviceId: d.id, source: "DHCP", lastSeenAt: { lt: now } } });
    for (const p of pools) {
      await tx.ipRouterPool.upsert({ where: { deviceId_name: { deviceId: d.id, name: p.name } }, create: { organizationId: d.organizationId, deviceId: d.id, ...p, seenAt: now }, update: { ...p, seenAt: now } });
    }
    await tx.ipRouterPool.deleteMany({ where: { deviceId: d.id, name: { notIn: pools.map((p) => p.name) } } });
  }, { timeout: 60_000 });
  return { leases: leases.length, pools: pools.length };
}

/** MikroTik routers with a REST login, in organizations with monitoring on. */
export function dhcpDevices(where: Prisma.NmsDeviceWhereInput = {}) {
  return prisma.nmsDevice.findMany({
    where: { enabled: true, state: { in: ["UP", "DEGRADED"] }, cliProtocol: "REST", cliCredentials: { not: null }, ...where },
    select: { id: true, organizationId: true, name: true, managementIp: true, cliProtocol: true, cliPort: true, cliCredentials: true },
  });
}
