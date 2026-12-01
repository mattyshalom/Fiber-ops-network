import { decryptCredentials } from "@/lib/nms/credentials";
import { openSession } from "@/lib/nms/snmp";
import { walkSubtree, type Session } from "@/lib/nms/snmp-walk";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { formatIp, maskLength, parseIp } from "@/lib/ipam/ip";
import { dhcpDevices, readDhcp } from "@/lib/ipam/dhcp";

/**
 * What the network itself says about addresses (docs/p13 T6): read over SNMP from every monitored
 * device, once an hour, reads only. Standard IP-MIB tables, answered by MikroTik, Huawei, VSOL and
 * most others:
 *   ipAdEntIfIndex / ipAdEntNetMask (1.3.6.1.2.1.4.20.1.2 / .3)  the device's own addresses and masks
 *   ipNetToMediaPhysAddress (1.3.6.1.2.1.4.22.1.2)                  its ARP table: address → MAC
 * Kept 30 days after last seen. "Read now" makes a device due at once.
 * MikroTik routers with a REST login also give their DHCP leases and address pools, every 15 minutes
 * (lib/ipam/dhcp.ts).
 */
export const IP_MIB = { ifIndex: "1.3.6.1.2.1.4.20.1.2", netmask: "1.3.6.1.2.1.4.20.1.3", arp: "1.3.6.1.2.1.4.22.1.2" } as const;
const EVERY_MS = 60 * 60_000;
const DHCP_EVERY_MS = 15 * 60_000;
const MAX_ARP = 20_000;
const KEEP_DAYS = 30;

type Device = { id: string; organizationId: string; name: string; managementIp: string; snmpPort: number; snmpCredentials: string };

const mac = (v: unknown) => (Buffer.isBuffer(v) && v.length === 6 ? [...v].map((b) => b.toString(16).padStart(2, "0")).join(":").toUpperCase() : null);
const ipFromOid = (oid: string, column: string) => {
  const rest = oid.replace(/^\./, "").slice(column.length + 1).split(".");
  return rest.length >= 4 ? { prefix: rest.slice(0, -4), ip: rest.slice(-4).join(".") } : null;
};

/** One device: its addresses and ARP table. */
export async function readDeviceAddresses(d: Device, s: Session, now = new Date()) {
  const own = new Map<string, { ifIndex: number | null; length: number | null }>();
  const a = await walkSubtree(s, IP_MIB.ifIndex, (vb) => { const r = ipFromOid(vb.oid, IP_MIB.ifIndex); if (r && typeof vb.value === "number") own.set(r.ip, { ifIndex: vb.value, length: null }); });
  // Masks arrive as an IpAddress ("255.255.255.252"), or as 4 raw bytes from some agents.
  const maskText = (v: unknown) => (typeof v === "string" ? v : Buffer.isBuffer(v) && v.length === 4 ? formatIp({ family: 4, value: BigInt(v.readUInt32BE(0)) }) : "");
  const b = await walkSubtree(s, IP_MIB.netmask, (vb) => { const r = ipFromOid(vb.oid, IP_MIB.netmask); const row = r && own.get(r.ip); if (row) row.length = maskLength(maskText(vb.value)); });
  const arp = new Map<string, { ifIndex: number; mac: string }>();
  const c = await walkSubtree(s, IP_MIB.arp, (vb) => {
    const r = ipFromOid(vb.oid, IP_MIB.arp); const m = mac(vb.value);
    if (r && m && m !== "00:00:00:00:00:00") arp.set(r.ip, { ifIndex: Number(r.prefix[0]), mac: m });
  }, { maxRows: MAX_ARP });

  const names = new Map((await prisma.nmsInterface.findMany({ where: { deviceId: d.id }, select: { ifIndex: true, name: true } })).map((i) => [i.ifIndex, i.name]));
  const rows = [
    ...[...own.entries()].filter(([ip]) => !ip.startsWith("127.")).map(([ip, o]) => ({ source: "INTERFACE", address: ip, prefixLength: o.length, ifIndex: o.ifIndex, mac: null as string | null })),
    ...[...arp.entries()].map(([ip, o]) => ({ source: "ARP", address: ip, prefixLength: null, ifIndex: o.ifIndex, mac: o.mac })),
  ].filter((r) => parseIp(r.address));
  for (const r of rows) {
    const data = { prefixLength: r.prefixLength, ifIndex: r.ifIndex, interfaceName: r.ifIndex !== null ? names.get(r.ifIndex) ?? null : null, mac: r.mac, lastSeenAt: now };
    await prisma.ipObservation.upsert({
      where: { deviceId_source_address: { deviceId: d.id, source: r.source, address: r.address } },
      create: { organizationId: d.organizationId, deviceId: d.id, source: r.source, address: r.address, family: 4, firstSeenAt: now, ...data },
      // A different MAC for the same address is a new holder: start its "first seen" again.
      update: data,
    });
  }
  await prisma.ipObservation.deleteMany({ where: { deviceId: d.id, lastSeenAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } } });
  return { addresses: own.size, arp: arp.size, complete: a.complete && b.complete && c.complete, error: a.error ?? b.error ?? c.error };
}

async function claim(key: string, now: Date, everyMs = EVERY_MS) {
  const due = new Date(now.getTime() - everyMs).toISOString();
  const n = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${now.toISOString()}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < ${due}`;
  return n > 0;
}

/** Make a device's (or every device's) address read due now. */
export async function readAddressesNow(organizationId: string, deviceId?: string) {
  const devices = await prisma.nmsDevice.findMany({ where: { organizationId, ...(deviceId ? { id: deviceId } : {}) }, select: { id: true } });
  await prisma.nmsWorkerState.updateMany({ where: { key: { in: devices.flatMap((d) => [`ipam.read.${d.id}`, `ipam.dhcp.${d.id}`]) } }, data: { value: "2000-01-01T00:00:00.000Z" } });
  return devices.length;
}

/** The poller's pass: every reachable device with SNMP whose hourly read is due. */
export async function runIpamCycle(now = new Date()) {
  const devices = await prisma.nmsDevice.findMany({
    where: { enabled: true, state: { in: ["UP", "DEGRADED"] }, snmpCredentials: { not: null }, organization: moduleWhere("monitoring") },
    select: { id: true, organizationId: true, name: true, managementIp: true, snmpPort: true, snmpCredentials: true },
  });
  const results: Array<{ device: string; addresses: number; arp: number; complete: boolean; error: string | null; leases?: number; pools?: number }> = [];
  for (const d of devices) {
    if (!(await claim(`ipam.read.${d.id}`, now))) continue;
    const s = openSession({ address: d.managementIp, port: d.snmpPort, credentials: decryptCredentials(d.snmpCredentials!), timeoutMs: 10_000, retries: 1 });
    try { results.push({ device: d.name, ...(await readDeviceAddresses(d as Device, s, now)) }); }
    catch (error) { results.push({ device: d.name, addresses: 0, arp: 0, complete: false, error: error instanceof Error ? error.message : "failed" }); }
    finally { s.close(); }
  }
  // DHCP leases and pools (MikroTik REST).
  for (const d of await dhcpDevices({ organization: moduleWhere("monitoring") })) {
    if (!(await claim(`ipam.dhcp.${d.id}`, now, DHCP_EVERY_MS))) continue;
    try { results.push({ device: d.name, addresses: 0, arp: 0, complete: true, error: null, ...(await readDhcp(d, undefined, now)) }); }
    catch (error) { results.push({ device: d.name, addresses: 0, arp: 0, leases: 0, pools: 0, complete: false, error: `DHCP: ${error instanceof Error ? error.message : "failed"}` }); }
  }
  return results;
}
