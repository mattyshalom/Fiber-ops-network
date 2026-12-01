import { prisma } from "@/lib/prisma";
import { inRanges, parseRanges } from "@/lib/ipam/dhcp";
import { classify, containsIp, containsPrefix, formatIp, ipKey, parseIp, parsePrefix, prefixOf, usableCount, type Ip, type Prefix } from "@/lib/ipam/ip";

/**
 * IP address management (docs/p13-operations-platform-plan.md T6). One picture per request from:
 *   - prefixes, VLANs and assignments people record;
 *   - subscriptions' static IPs (billing) and the addresses PPPoE sessions were given (RADIUS);
 *   - what the routers report: their own interface addresses and ARP tables (lib/ipam/collect.ts), and
 *     MikroTik DHCP leases and address pools (lib/ipam/dhcp.ts).
 * Nothing here changes a device.
 */

export const PREFIX_USES = ["INFRASTRUCTURE", "MANAGEMENT", "LOOPBACK", "TRANSIT", "CUSTOMER_STATIC", "PPPOE_POOL", "DHCP_POOL", "CGNAT_POOL", "PUBLIC_BLOCK", "OTHER"] as const;
export const POOL_USES = new Set(["PPPOE_POOL", "DHCP_POOL", "CGNAT_POOL"]);
const RECENT_DAYS = 7;

export type Used = {
  address: string; ip: Ip;
  source: "ASSIGNMENT" | "SUBSCRIPTION" | "SESSION" | "INTERFACE" | "ARP" | "DHCP";
  holder: string; kind?: string;
  customer?: { id: string; accountRef: string; name: string } | null;
  device?: { id: string; name: string } | null;
  mac?: string | null; at?: Date | null; online?: boolean;
  /** DHCP leases: given out by the router (dynamic) or reserved for a MAC (static), and bound now or not. */
  lease?: { dynamic: boolean; bound: boolean; hostName: string | null };
};

/** Every address the organization is known to use, from every source. */
export async function usedAddresses(organizationId: string, now = new Date()): Promise<Used[]> {
  const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000);
  const [assignments, statics, observations, sessions] = await Promise.all([
    prisma.ipAssignment.findMany({ where: { organizationId }, select: { address: true, kind: true, description: true, updatedAt: true, customer: { select: { id: true, accountRef: true, name: true } }, device: { select: { id: true, name: true } } } }),
    prisma.subscription.findMany({ where: { organizationId, staticIp: { not: null }, status: { not: "TERMINATED" } }, select: { staticIp: true, username: true, customer: { select: { id: true, accountRef: true, name: true } } } }),
    prisma.ipObservation.findMany({ where: { organizationId, lastSeenAt: { gte: since } }, select: { source: true, address: true, mac: true, interfaceName: true, hostName: true, detail: true, lastSeenAt: true, device: { select: { id: true, name: true } } } }),
    // Addresses PPPoE sessions were given (online now, or in the last week).
    prisma.$queryRaw<Array<{ ip: string; username: string; online: boolean; at: Date | null; customerId: string; accountRef: string; name: string }>>`
      SELECT DISTINCT ON (host(r.framedipaddress)) host(r.framedipaddress) AS ip, r.username, r.acctstoptime IS NULL AS online,
        COALESCE(r.acctupdatetime, r.acctstarttime) AS at, c.id AS "customerId", c."accountRef", c.name
      FROM radius.radacct r JOIN "Subscription" s ON s.username = r.username JOIN "Customer" c ON c.id = s."customerId"
      WHERE s."organizationId" = ${organizationId}::uuid AND r.framedipaddress IS NOT NULL AND (r.acctstoptime IS NULL OR r.acctstoptime > ${since})
      ORDER BY host(r.framedipaddress), r.acctstarttime DESC`.catch(() => []),
  ]);
  const out: Used[] = [];
  const push = (u: Omit<Used, "ip">) => { const ip = parseIp(u.address); if (ip) out.push({ ...u, address: formatIp(ip), ip }); };
  for (const a of assignments) push({ address: a.address, source: "ASSIGNMENT", kind: a.kind, holder: [a.customer ? `${a.customer.accountRef} · ${a.customer.name}` : a.device?.name, a.description].filter(Boolean).join(" · ") || a.kind.toLowerCase(), customer: a.customer, device: a.device, at: a.updatedAt });
  for (const s of statics) push({ address: s.staticIp!, source: "SUBSCRIPTION", holder: `${s.customer.accountRef} · ${s.customer.name}`, customer: s.customer });
  for (const r of sessions) push({ address: r.ip, source: "SESSION", holder: `${r.accountRef} · ${r.name} (${r.username})`, customer: { id: r.customerId, accountRef: r.accountRef, name: r.name }, at: r.at, online: r.online });
  for (const o of observations) {
    if (o.source === "DHCP") {
      const d = (o.detail ?? {}) as { server?: string | null; status?: string | null; dynamic?: boolean; comment?: string | null };
      const lease = { dynamic: !!d.dynamic, bound: d.status === "bound", hostName: o.hostName };
      push({ address: o.address, source: "DHCP", holder: `${[o.hostName, o.mac].filter(Boolean).join(" · ") || "?"} (DHCP ${lease.dynamic ? "lease" : "reservation"}${d.status ? `, ${d.status}` : ""} on ${o.device.name}${d.server ? ` · ${d.server}` : ""}${d.comment ? `; ${d.comment}` : ""})`, device: o.device, mac: o.mac, at: o.lastSeenAt, lease });
      continue;
    }
    push({ address: o.address, source: o.source as Used["source"], holder: o.source === "INTERFACE" ? `${o.device.name}${o.interfaceName ? ` · ${o.interfaceName}` : ""}` : `${o.mac ?? "?"} (ARP on ${o.device.name}${o.interfaceName ? ` · ${o.interfaceName}` : ""})`, device: o.device, mac: o.mac, at: o.lastSeenAt });
  }
  return out;
}

type PrefixRow = { id: string; cidr: string; use: string; description: string | null; siteAssetId: string | null; vlanId: string | null; gateway: string | null; asn: number | null; announced: boolean };

/** Prefixes as a tree, each with how many addresses are in use. */
export function prefixTree(prefixes: PrefixRow[], used: Used[]) {
  const parsed = prefixes.map((p) => ({ row: p, prefix: parsePrefix(p.cidr)! })).filter((p) => p.prefix)
    .sort((a, b) => a.prefix.family - b.prefix.family || (a.prefix.network < b.prefix.network ? -1 : a.prefix.network > b.prefix.network ? 1 : a.prefix.length - b.prefix.length));
  const distinct = new Map<string, Ip>();
  for (const u of used) distinct.set(u.address, u.ip);
  const addresses = [...distinct.values()];
  return parsed.map(({ row, prefix }) => {
    const parents = parsed.filter((o) => o.row.id !== row.id && containsPrefix(o.prefix, prefix) && o.prefix.length < prefix.length);
    const parent = parents.sort((a, b) => b.prefix.length - a.prefix.length)[0];
    const inside = addresses.filter((ip) => containsIp(prefix, ip)).length;
    const usable = usableCount(prefix);
    return {
      ...row, family: prefix.family, length: prefix.length, class: classify(prefix), depth: parents.length, parentId: parent?.row.id ?? null,
      used: inside, usable: usable > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(usable), usableText: usable.toString(),
      utilization: usable > BigInt(0) && usable <= BigInt(1e12) ? Math.round((inside / Number(usable)) * 1000) / 10 : null,
      pool: POOL_USES.has(row.use),
    };
  });
}

/** `deviceIds`: the monitored devices it involves (IP alarms are raised on them; lib/ipam/alarms.ts). */
export type Problem = { kind: string; severity: "error" | "warning"; address?: string; cidr?: string; message: string; deviceIds?: string[]; key?: string };
export type RouterPoolRow = { name: string; ranges: string; size: number; used: number; device: { id: string; name: string } };

/** Conflicts and risks, worked out from the same picture (and the routers' own pools, when read). */
export function findProblems(prefixes: PrefixRow[], used: Used[], now = new Date(), pools: RouterPoolRow[] = []): Problem[] {
  const poolRanges = pools.map((p) => ({ pool: p, ranges: parseRanges(p.ranges) }));
  const problems: Problem[] = [];
  const parsed = prefixes.map((p) => ({ row: p, prefix: parsePrefix(p.cidr)! })).filter((p) => p.prefix);
  const byAddress = new Map<string, Used[]>();
  for (const u of used) byAddress.set(u.address, [...(byAddress.get(u.address) ?? []), u]);
  const dayAgo = now.getTime() - 86_400_000;
  for (const [address, list] of byAddress) {
    // Customers holding the same address (assigned, static on a subscription, or in a session online now).
    const holders = new Map<string, string>();
    for (const u of list) if (u.customer && (u.source !== "SESSION" || u.online)) holders.set(u.customer.id, `${u.customer.accountRef} (${u.source === "SESSION" ? "PPPoE session" : u.source === "SUBSCRIPTION" ? "static on subscription" : "assigned"})`);
    const ids = (rows: Used[]) => [...new Set(rows.flatMap((u) => (u.device ? [u.device.id] : [])))];
    if (holders.size > 1) problems.push({ kind: "TWO_CUSTOMERS", severity: "error", address, key: `TWO_CUSTOMERS:${address}`, deviceIds: ids(list), message: `${address} is used by ${[...holders.values()].join(" and ")}.` });
    const devices = new Set(list.filter((u) => u.source === "INTERFACE").map((u) => u.device?.name));
    if (devices.size > 1) problems.push({ kind: "TWO_DEVICES", severity: "error", address, key: `TWO_DEVICES:${address}`, deviceIds: ids(list.filter((u) => u.source === "INTERFACE")), message: `${address} is configured on ${[...devices].join(" and ")}.` });
    // ARP and bound DHCP leases: two MACs on one address means two devices may be using it.
    const macRows = list.filter((u) => (u.source === "ARP" || (u.source === "DHCP" && u.lease?.bound)) && u.mac && (u.at?.getTime() ?? 0) >= dayAgo);
    const macs = new Set(macRows.map((u) => u.mac));
    if (macs.size > 1) problems.push({ kind: "TWO_MACS", severity: "error", address, key: `TWO_MACS:${address}`, deviceIds: ids(macRows), message: `${address} answered from ${macs.size} different MAC addresses in the last day (${[...macs].join(", ")}): two devices may be using it.` });
    const reserved = list.find((u) => u.source === "ASSIGNMENT" && u.kind === "RESERVED");
    const live = list.find((u) => (u.source === "ARP" || (u.source === "SESSION" && u.online) || (u.source === "DHCP" && u.lease?.bound)) && (u.at?.getTime() ?? 0) >= dayAgo);
    if (reserved && live) problems.push({ kind: "RESERVED_IN_USE", severity: "warning", address, message: `${address} is reserved but in use (${live.holder}).` });
    const fixed = list.find((u) => (u.source === "SUBSCRIPTION" || (u.source === "ASSIGNMENT" && u.kind === "STATIC")));
    const pool = fixed && parsed.find((p) => POOL_USES.has(p.row.use) && containsIp(p.prefix, fixed.ip));
    if (fixed && pool) problems.push({ kind: "STATIC_IN_POOL", severity: "warning", address, cidr: pool.row.cidr, message: `${address} (${fixed.holder}) is a fixed address inside the pool ${pool.row.cidr}: the pool may hand it to someone else.` });
    const routerPool = fixed && poolRanges.find((p) => inRanges(p.ranges, fixed.ip));
    if (fixed && routerPool) problems.push({ kind: "STATIC_IN_ROUTER_POOL", severity: "warning", address, message: `${address} (${fixed.holder}) is a fixed address inside the pool "${routerPool.pool.name}" on ${routerPool.pool.device.name} (${routerPool.pool.ranges}): the router may hand it to someone else.` });
    const handedOut = fixed && list.find((u) => u.source === "DHCP" && u.lease?.dynamic && u.lease.bound);
    if (fixed && handedOut) problems.push({ kind: "DHCP_ON_FIXED", severity: "error", address, key: `DHCP_ON_FIXED:${address}`, deviceIds: ids([handedOut]), message: `${address} is fixed for ${fixed.holder}, but DHCP gave it to ${handedOut.holder}.` });
    if (parsed.length && (fixed || list.some((u) => u.source === "ASSIGNMENT")) && !parsed.some((p) => containsIp(p.prefix, list[0].ip))) {
      problems.push({ kind: "OUTSIDE_PREFIX", severity: "warning", address, message: `${address} (${list[0].holder}) is not inside any recorded prefix.` });
    }
  }
  for (const t of prefixTree(prefixes, used)) {
    if ((t.pool || t.use === "CUSTOMER_STATIC") && t.utilization !== null && t.utilization >= 90) {
      problems.push({ kind: "NEARLY_FULL", severity: t.utilization >= 100 ? "error" : "warning", cidr: t.cidr, message: `${t.cidr} (${t.use.replaceAll("_", " ").toLowerCase()}) is ${t.utilization} % used (${t.used} of ${t.usableText}).` });
    }
  }
  for (const p of pools) {
    const pct = p.size ? Math.round((p.used / p.size) * 1000) / 10 : 0;
    if (p.size && pct >= 90) problems.push({ kind: "ROUTER_POOL_NEARLY_FULL", severity: pct >= 100 ? "error" : "warning", key: `POOL:${p.device.id}:${p.name}`, deviceIds: [p.device.id], message: `The pool "${p.name}" on ${p.device.name} (${p.ranges}) is ${pct} % used (${p.used} of ${p.size}).` });
  }
  return problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
}

/** The routers' own address pools (MikroTik), with how full each is and the recorded prefix holding it. */
export async function routerPools(organizationId: string, prefixes: PrefixRow[]) {
  const rows = await prisma.ipRouterPool.findMany({ where: { organizationId }, orderBy: [{ device: { name: "asc" } }, { name: "asc" }], select: { id: true, name: true, ranges: true, size: true, used: true, nextPool: true, seenAt: true, device: { select: { id: true, name: true } } } });
  const parsed = prefixes.map((p) => ({ row: p, prefix: parsePrefix(p.cidr) })).filter((p): p is { row: PrefixRow; prefix: Prefix } => !!p.prefix);
  return rows.map((r) => {
    const ranges = parseRanges(r.ranges);
    const inside = parsed.filter((p) => ranges.length && ranges.every((x) => containsIp(p.prefix, x.from) && containsIp(p.prefix, x.to))).sort((a, b) => b.prefix.length - a.prefix.length)[0];
    return { ...r, utilization: r.size ? Math.round((r.used / r.size) * 1000) / 10 : null, prefix: inside ? { cidr: inside.row.cidr, use: inside.row.use } : null };
  });
}

/** Networks seen on router interfaces that no recorded prefix covers: one click to add. */
export async function prefixSuggestions(organizationId: string, prefixes: PrefixRow[]) {
  const recorded = prefixes.map((p) => parsePrefix(p.cidr)).filter((p): p is Prefix => !!p);
  const seen = await prisma.ipObservation.findMany({ where: { organizationId, source: "INTERFACE", prefixLength: { not: null, lt: 32 } }, select: { address: true, prefixLength: true, interfaceName: true, device: { select: { name: true } } } });
  const out = new Map<string, { cidr: string; class: string; seenOn: string[] }>();
  for (const o of seen) {
    const ip = parseIp(o.address); if (!ip) continue;
    const p = prefixOf(ip, o.prefixLength!);
    if (recorded.some((r) => containsPrefix(r, p))) continue;
    const s = out.get(p.text) ?? { cidr: p.text, class: classify(p), seenOn: [] };
    s.seenOn.push(`${o.device.name}${o.interfaceName ? ` · ${o.interfaceName}` : ""} (${o.address})`);
    out.set(p.text, s);
  }
  return [...out.values()].sort((a, b) => ipKey(4, parsePrefix(a.cidr)!.network).localeCompare(ipKey(4, parsePrefix(b.cidr)!.network)));
}

/** VLAN numbers found in device interface names (vlan100, VLAN-200, ether1.300, sfp1.100). */
export function vlanFromName(name: string): number | null {
  const m = /vlan[\s_-]?(\d{1,4})\b/i.exec(name) ?? /^[a-z][\w-]*\.(\d{1,4})$/i.exec(name);
  const vid = m ? Number(m[1]) : NaN;
  return vid >= 1 && vid <= 4094 ? vid : null;
}

export async function vlanSightings(organizationId: string) {
  const interfaces = await prisma.nmsInterface.findMany({ where: { organizationId }, select: { name: true, ifType: true, device: { select: { id: true, name: true } } } });
  const by = new Map<number, string[]>();
  for (const i of interfaces) {
    const vid = vlanFromName(i.name);
    if (vid !== null) by.set(vid, [...(by.get(vid) ?? []), `${i.device.name} · ${i.name}`]);
  }
  return by;
}

/** Everything known about one address, a network, or a search word. */
export function search(used: Used[], prefixes: PrefixRow[], q: string) {
  const text = q.trim();
  const ip = parseIp(text);
  const net = parsePrefix(text);
  const lower = text.toLowerCase();
  const rows = ip ? used.filter((u) => u.address === formatIp(ip))
    : net ? used.filter((u) => containsIp(net, u.ip))
    : used.filter((u) => `${u.address} ${u.holder} ${u.mac ?? ""} ${u.lease?.hostName ?? ""} ${u.customer?.accountRef ?? ""} ${u.customer?.name ?? ""} ${u.device?.name ?? ""}`.toLowerCase().includes(lower));
  const within = ip ? prefixes.filter((p) => { const x = parsePrefix(p.cidr); return x && containsIp(x, ip); }).map((p) => p.cidr) : [];
  return {
    within,
    results: rows.sort((a, b) => (a.ip.value < b.ip.value ? -1 : a.ip.value > b.ip.value ? 1 : a.source.localeCompare(b.source))).slice(0, 500)
      .map((u) => ({ address: u.address, source: u.source, holder: u.holder, kind: u.kind, customer: u.customer, device: u.device, mac: u.mac, at: u.at, online: u.online })),
    truncated: rows.length > 500,
  };
}
