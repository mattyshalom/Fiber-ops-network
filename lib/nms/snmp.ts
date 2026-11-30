import snmp from "net-snmp";
import type { SnmpCredentials } from "@/lib/nms/credentials";
import { isMikrotik, MIKROTIK, parseGauges, parseOptics, type Optics, type Sensor } from "@/lib/nms/mikrotik";

/**
 * Read-only SNMP access using standard MIBs every vendor implements
 * (SNMPv2-MIB system group, IF-MIB ifTable / ifXTable). Vendor tables (CPU,
 * temperature, OLT ONT tables) come later as vendor profiles (docs/p7-nms.md §4).
 */

export type SnmpTarget = { address: string; port: number; credentials: SnmpCredentials; timeoutMs?: number; retries?: number };

export const OID = {
  sysDescr: "1.3.6.1.2.1.1.1.0",
  sysObjectID: "1.3.6.1.2.1.1.2.0",
  sysUpTime: "1.3.6.1.2.1.1.3.0",
  sysName: "1.3.6.1.2.1.1.5.0",
  ifTable: "1.3.6.1.2.1.2.2",
  ifXTable: "1.3.6.1.2.1.31.1.1",
  /** HOST-RESOURCES-MIB: hrProcessorTable (column 2 hrProcessorLoad) and hrStorageTable. */
  hrProcessorTable: "1.3.6.1.2.1.25.3.3",
  hrStorageTable: "1.3.6.1.2.1.25.2.3",
  /** MAU-MIB ifMauType column (index: ifIndex.ifMauIndex), value = a dot3MauType OID. */
  ifMauType: "1.3.6.1.2.1.26.2.1.1.3",
  /** hrStorageType value for RAM. */
  hrStorageRam: "1.3.6.1.2.1.25.2.1.2",
  /** hrStorageType value for flash / disk (RouterOS: "system disk"). */
  hrStorageFixedDisk: "1.3.6.1.2.1.25.2.1.4",
} as const;

/** ifEntry columns read each poll. */
const IF = { descr: 2, type: 3, speed: 5, admin: 7, oper: 8, lastChange: 9, inOctets: 10, inErrors: 14, outOctets: 16, outErrors: 20 } as const;
/** ifXEntry columns read each poll. */
const IFX = { name: 1, hcInOctets: 6, hcOutOctets: 10, highSpeed: 15, alias: 18 } as const;

type Session = ReturnType<typeof snmp.createSession>;

export function openSession(target: SnmpTarget): Session {
  const common = { port: target.port, timeout: target.timeoutMs ?? 2000, retries: target.retries ?? 1, transport: "udp4" as const };
  const credentials = target.credentials;
  if (credentials.version === "V2C") {
    return snmp.createSession(target.address, credentials.community, { ...common, version: snmp.Version2c });
  }
  const level = { noAuthNoPriv: snmp.SecurityLevel.noAuthNoPriv, authNoPriv: snmp.SecurityLevel.authNoPriv, authPriv: snmp.SecurityLevel.authPriv }[credentials.securityLevel];
  const user = {
    name: credentials.username,
    level,
    ...(credentials.authProtocol ? { authProtocol: snmp.AuthProtocols[credentials.authProtocol], authKey: credentials.authKey } : {}),
    ...(credentials.privProtocol ? { privProtocol: snmp.PrivProtocols[credentials.privProtocol], privKey: credentials.privKey } : {}),
  };
  return snmp.createV3Session(target.address, user as Parameters<typeof snmp.createV3Session>[1], { ...common, version: snmp.Version3 } as Parameters<typeof snmp.createV3Session>[2]);
}

export type Raw = string | number | bigint | boolean | Buffer | null | undefined;

/** OCTET STRING values arrive as bytes; printable text is returned as text, trailing NULs removed. */
export function asText(value: Raw): string | null {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return value.toString("utf8").replace(/\0+$/, "").trim() || null;
  return String(value).trim() || null;
}

/** Port speed in Mb/s, or null when missing or implausible (under 1 Mb/s). */
export function plausibleSpeed(mbps: number | null | undefined): number | null {
  return mbps !== null && mbps !== undefined && Number.isFinite(mbps) && mbps >= 1 ? mbps : null;
}

export function asNumber(value: Raw): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (Buffer.isBuffer(value) && value.length <= 8) return Number(asCounter(value));
  return null;
}

/** Counter32 arrives as a number, Counter64 as 8 bytes (or a bigint): returned as a decimal string. */
export function asCounter(value: Raw): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value === "bigint") return value.toString();
  if (Buffer.isBuffer(value) && value.length > 0 && value.length <= 8) {
    return value.reduce((total, byte) => total * BigInt(256) + BigInt(byte), BigInt(0)).toString();
  }
  return undefined;
}

function get(session: Session, oids: string[]) {
  return new Promise<Map<string, Raw>>((resolve, reject) => {
    session.get(oids, (error, varbinds) => {
      if (error) return reject(error);
      const values = new Map<string, Raw>();
      for (const varbind of varbinds ?? []) {
        if (!snmp.isVarbindError(varbind)) values.set(varbind.oid, varbind.value as Raw);
      }
      resolve(values);
    });
  });
}

/**
 * Selected columns of a table (pass the table OID, e.g. ifTable, not its entry),
 * keyed by row index then column number. net-snmp returns { [rowIndex]: { [column]: value } }
 * whatever its type definitions say. Missing tables give no rows.
 */
function tableColumns(session: Session, tableOid: string, columns: number[]) {
  return new Promise<Map<number, Map<number, Raw>>>((resolve, reject) => {
    session.tableColumns(tableOid, columns.map(String), 20, (error, table) => {
      if (error) return reject(error);
      const rows = new Map<number, Map<number, Raw>>();
      for (const [index, cells] of Object.entries((table ?? {}) as Record<string, Record<string, unknown>>)) {
        if (!/^\d+$/.test(index)) continue;
        rows.set(Number(index), new Map(Object.entries(cells).map(([column, value]) => [Number(column), value as Raw])));
      }
      resolve(rows);
    });
  });
}

export type SnmpInterface = {
  ifIndex: number;
  name: string;
  alias: string | null;
  /** Name and alias came from ifXTable this poll. When false (the table did not answer, e.g. a busy
   *  OLT), `name` is the long ifDescr and `alias` is unknown, so the poller keeps what it had. */
  fromIfX?: boolean;
  ifType: number | null;
  speedMbps: number | null;
  adminStatus: number | null;
  operStatus: number | null;
  /** sysUpTime hundredths at the last state change. */
  lastChange: number | null;
  in?: string;
  out?: string;
  inErr?: string;
  outErr?: string;
  bits: 32 | 64;
  /** MAU-MIB transceiver type (dot3MauType OID), when the device reports it. */
  mauTypeOid: string | null;
};

export type SnmpReading = {
  sysName: string | null;
  sysDescr: string | null;
  sysObjectId: string | null;
  /** Seconds since the SNMP agent (re)started. */
  uptimeSeconds: number | null;
  /** The same in hundredths of a second (sysUpTime), for comparing with ifLastChange. */
  uptimeTicks: number | null;
  /** Average load over all processors (0–100), when HOST-RESOURCES-MIB is supported. */
  cpuPct: number | null;
  /** RAM in use (0–100), when HOST-RESOURCES-MIB is supported. */
  memoryPct: number | null;
  /** Busiest single processor (0–100). */
  cpuMaxPct: number | null;
  /** Flash / disk in use (0–100), when HOST-RESOURCES-MIB reports a fixed disk: the fullest disk. */
  diskPct: number | null;
  /** Each fixed disk (servers have several; T8). Empty when none is reported. */
  disks: Disk[];
  /** Vendor health sensors (MikroTik); null when the device has none we read. */
  sensors: Sensor[] | null;
  /** SFP diagnostics per optical port (MikroTik). */
  optics: Optics[];
  interfaces: SnmpInterface[];
};

/** One poll: system group, then the interface tables. Throws if the device does not answer. */
export async function readDevice(target: SnmpTarget): Promise<SnmpReading> {
  const session = openSession(target);
  session.on("error", () => {});
  try {
    const system = await get(session, [OID.sysName, OID.sysDescr, OID.sysObjectID, OID.sysUpTime]);
    const uptimeTicks = asNumber(system.get(OID.sysUpTime));
    const ifRows = await tableColumns(session, OID.ifTable, Object.values(IF));
    // ifXTable is optional (very old or minimal agents); fall back to 32-bit counters.
    const ifxRows = await tableColumns(session, OID.ifXTable, Object.values(IFX)).catch(() => new Map<number, Map<number, Raw>>());
    const mauTypes = await readMauTypes(session).catch(() => new Map<number, string>());
    const interfaces: SnmpInterface[] = [...ifRows.entries()].sort(([a], [b]) => a - b).map(([ifIndex, row]) => {
      const x = ifxRows.get(ifIndex);
      const hcIn = asCounter(x?.get(IFX.hcInOctets));
      const hcOut = asCounter(x?.get(IFX.hcOutOctets));
      const highSpeed = asNumber(x?.get(IFX.highSpeed));
      const speed = asNumber(row.get(IF.speed));
      const sixtyFour = hcIn !== undefined && hcOut !== undefined;
      return {
        ifIndex,
        name: asText(x?.get(IFX.name)) ?? asText(row.get(IF.descr)) ?? `if${ifIndex}`,
        alias: asText(x?.get(IFX.alias)),
        fromIfX: x !== undefined,
        ifType: asNumber(row.get(IF.type)),
        // ifSpeed tops out at 4.29 Gb/s; ifHighSpeed (Mb/s) is used when present. A speed under
        // 1 Mb/s is a vendor bug (some OLTs report GPON / GE ports as a few bits per second), not a real
        // port: treat it as unknown so utilisation and its alarm are not computed against it.
        speedMbps: plausibleSpeed(highSpeed ? highSpeed : speed !== null ? speed / 1_000_000 : null),
        adminStatus: asNumber(row.get(IF.admin)),
        operStatus: asNumber(row.get(IF.oper)),
        lastChange: asNumber(row.get(IF.lastChange)),
        in: sixtyFour ? hcIn : asCounter(row.get(IF.inOctets)),
        out: sixtyFour ? hcOut : asCounter(row.get(IF.outOctets)),
        inErr: asCounter(row.get(IF.inErrors)),
        outErr: asCounter(row.get(IF.outErrors)),
        bits: sixtyFour ? 64 : 32,
        mauTypeOid: mauTypes.get(ifIndex) ?? null,
      };
    });
    const host = await readHostResources(session);
    const sysObjectId = asText(system.get(OID.sysObjectID));
    const vendor = isMikrotik(sysObjectId) ? await readMikrotik(session) : { sensors: null, optics: [] };
    return {
      ...host,
      ...vendor,
      sysName: asText(system.get(OID.sysName)),
      sysDescr: asText(system.get(OID.sysDescr)),
      sysObjectId: asText(system.get(OID.sysObjectID)),
      uptimeSeconds: uptimeTicks === null ? null : Math.floor(uptimeTicks / 100),
      uptimeTicks,
      interfaces,
    };
  } finally {
    session.close();
  }
}

/**
 * MAU-MIB ifMauType per interface. The table is indexed by ifIndex and a MAU
 * number, so it is walked directly; the first MAU of each interface is used.
 * Most routers do not implement MAU-MIB; then nothing is returned.
 */
function readMauTypes(session: Session) {
  return new Promise<Map<number, string>>((resolve, reject) => {
    const types = new Map<number, string>();
    session.subtree(OID.ifMauType, 20, (varbinds) => {
      for (const varbind of varbinds) {
        if (snmp.isVarbindError(varbind)) continue;
        const [ifIndex] = varbind.oid.slice(OID.ifMauType.length + 1).split(".");
        const value = asText(varbind.value as Raw);
        if (/^\d+$/.test(ifIndex ?? "") && value && !types.has(Number(ifIndex))) types.set(Number(ifIndex), value);
      }
    }, (error) => (error ? reject(error) : resolve(types)));
  });
}

/**
 * CPU and memory from HOST-RESOURCES-MIB (RFC 2790). MikroTik RouterOS, Linux
 * and many switches support it; devices that do not simply report nothing.
 * CPU is the average hrProcessorLoad over all processors; memory is used ÷
 * size over every hrStorage entry of type RAM.
 */
export type Disk = { name: string; sizeBytes: number; usedPct: number };

/**
 * Mounts that are not real disks: snap images (always 100 % full, read-only), and the kernel's
 * memory file systems some agents list as fixed disks.
 */
export const pseudoDisk = (name: string) => /^\/(snap|run|dev|sys|proc)(\/|$)/.test(name) || /^\/var\/lib\/(docker|containerd)\/.+/.test(name);

export async function readHostResources(session: Session): Promise<{ cpuPct: number | null; cpuMaxPct: number | null; memoryPct: number | null; diskPct: number | null; disks: Disk[] }> {
  const processors = await tableColumns(session, OID.hrProcessorTable, [2]).catch(() => new Map<number, Map<number, Raw>>());
  const loads = [...processors.values()].map((row) => asNumber(row.get(2))).filter((v): v is number => v !== null && v >= 0 && v <= 100);
  const storage = await tableColumns(session, OID.hrStorageTable, [2, 3, 4, 5, 6]).catch(() => new Map<number, Map<number, Raw>>());
  return hostResourcesFrom(loads, storage);
}

/** CPU, memory and disks from the processor loads and hrStorage rows (pure, for tests). */
export function hostResourcesFrom(loads: number[], storage: Map<number, Map<number, Raw>>) {
  let size = 0; let used = 0;
  const disks: Disk[] = [];
  for (const row of storage.values()) {
    const type = asText(row.get(2));
    const units = asNumber(row.get(4)) ?? 1;
    if (type === OID.hrStorageRam) {
      size += (asNumber(row.get(5)) ?? 0) * units;
      used += (asNumber(row.get(6)) ?? 0) * units;
    } else if (type === OID.hrStorageFixedDisk) {
      const name = asText(row.get(3)) ?? "disk";
      const total = (asNumber(row.get(5)) ?? 0) * units;
      if (total <= 0 || pseudoDisk(name)) continue;
      disks.push({ name: name.slice(0, 120), sizeBytes: total, usedPct: Math.round(Math.min(100, (((asNumber(row.get(6)) ?? 0) * units) / total) * 100) * 10) / 10 });
    }
  }
  const round = (v: number) => Math.round(v * 10) / 10;
  disks.sort((a, b) => b.usedPct - a.usedPct);
  return {
    disks: disks.slice(0, 40),
    cpuPct: loads.length ? round(loads.reduce((a, b) => a + b, 0) / loads.length) : null,
    cpuMaxPct: loads.length ? Math.max(...loads) : null,
    memoryPct: size > 0 ? round(Math.min(100, (used / size) * 100)) : null,
    // The fullest disk: one full disk stops a server even when the others are empty.
    diskPct: disks.length ? disks[0].usedPct : null,
  };
}

/** MikroTik health gauges and SFP diagnostics (lib/nms/mikrotik.ts). Missing tables give nothing. */
async function readMikrotik(session: Session): Promise<{ sensors: Sensor[] | null; optics: Optics[] }> {
  const cells = (rows: Map<number, Map<number, Raw>>) => new Map([...rows].map(([i, row]) => [i, new Map([...row].map(([c, v]) => [c, Buffer.isBuffer(v) ? asText(v) : typeof v === "number" ? v : asNumber(v)] as const))]));
  const [gauges, optical] = await Promise.all([
    tableColumns(session, MIKROTIK.gaugeTable, [2, 3, 4]).catch(() => new Map<number, Map<number, Raw>>()),
    tableColumns(session, MIKROTIK.opticalTable, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14]).catch(() => new Map<number, Map<number, Raw>>()),
  ]);
  const sensors = parseGauges(cells(gauges));
  return { sensors: sensors.length ? sensors : null, optics: parseOptics(cells(optical)) };
}
