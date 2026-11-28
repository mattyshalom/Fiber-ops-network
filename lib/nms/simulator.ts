import snmp from "net-snmp";

/**
 * A simulated SNMP device (SNMPv2c, read-only) for tests and demos: system
 * group plus IF-MIB ifTable/ifXTable with traffic counters that grow at the
 * configured rates. Ports can be taken down and the whole device can be
 * "unplugged" (agent closed) and plugged back in. With `mikrotik`, it also answers
 * as RouterOS does: sysObjectID 14988.1, the health gauge table and the SFP
 * optical table, in the layout of a real CCR2004 walk (lib/nms/mikrotik.ts).
 *
 *   const sim = await startSimulatedDevice({ port: 16101, community: "sim", sysName: "core-1", interfaces: [...] });
 *   sim.setInterfaceUp(2, false); await sim.unplug(); await sim.plugIn(); await sim.stop();
 */

export type SimulatedInterface = {
  name: string;
  alias?: string;
  speedMbps: number;
  /** Bits per second in each direction while the port is up. */
  inBps?: number;
  outBps?: number;
  up?: boolean;
  /** IANAifType (default 6, ethernetCsmacd). */
  ifType?: number;
  /** MAU-MIB dot3MauType OID; when any port has one, ifMauTable is served. */
  mauTypeOid?: string;
};

export type SimulatedDeviceOptions = {
  port: number;
  community: string;
  address?: string;
  sysName: string;
  sysDescr?: string;
  interfaces: SimulatedInterface[];
  /** HOST-RESOURCES-MIB: load per processor (0–100). Omit to simulate a device without it. */
  cpuLoads?: number[];
  /** HOST-RESOURCES-MIB RAM entry, in KiB. */
  memory?: { sizeKb: number; usedKb: number };
  /** Answer as MikroTik RouterOS with health gauges and SFP diagnostics. */
  mikrotik?: { sensors: SimulatedSensor[]; optics: SimulatedOptics[] };
};

/** unit: 1 °C, 2 rpm, 3 dV, 4 dA, 5 dW, 6 status (MIKROTIK-MIB). */
export type SimulatedSensor = { name: string; value: number; unit: number };
/** Raw values as the router sends them: wavelength in 1/100 nm, voltage mV, power in 1/1000 dBm. */
export type SimulatedOptics = { ifIndex: number; rxLoss?: boolean; txFault?: boolean; wavelength?: number; temperatureC?: number; voltageMv?: number; biasMa?: number; txPower?: number; rxPower?: number; vendor?: string; serial?: string; part?: string };

const RO = snmp.MaxAccess["read-only"];
const T = snmp.ObjectType;

function counter64(value: bigint) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(value % (BigInt(1) << BigInt(64)));
  return buffer;
}

export async function startSimulatedDevice(options: SimulatedDeviceOptions) {
  const address = options.address ?? "127.0.0.1";
  const startedAt = Date.now();
  const ports = options.interfaces.map((item, i) => ({
    ...item,
    ifIndex: i + 1,
    up: item.up ?? true,
    inOctets: BigInt(0),
    outOctets: BigInt(0),
    lastChangeTicks: 0,
  }));
  let cpuLoads = options.cpuLoads ? [...options.cpuLoads] : null;
  let memoryUsedKb = options.memory?.usedKb ?? 0;
  const sensors = options.mikrotik?.sensors.map((s) => ({ ...s })) ?? [];
  const optics = options.mikrotik?.optics.map((o) => ({ ...o })) ?? [];
  let lastTick = Date.now();
  let agent: ReturnType<typeof snmp.createAgent> | null = null;
  let currentMib: ReturnType<ReturnType<typeof snmp.createAgent>["getMib"]> | null = null;
  let timer: NodeJS.Timeout | null = null;

  const ticks = () => Math.floor((Date.now() - startedAt) / 10);

  function advanceCounters() {
    const now = Date.now();
    const seconds = (now - lastTick) / 1000;
    lastTick = now;
    for (const port of ports) {
      if (!port.up) continue;
      port.inOctets += BigInt(Math.round(((port.inBps ?? 0) / 8) * seconds));
      port.outOctets += BigInt(Math.round(((port.outBps ?? 0) / 8) * seconds));
    }
  }

  function writeValues(mib: ReturnType<ReturnType<typeof snmp.createAgent>["getMib"]>) {
    mib.setScalarValue("sysUpTime", ticks());
    cpuLoads?.forEach((load, i) => mib.setTableSingleCell("hrProcessorEntry", 2, [i + 1], Math.round(load)));
    if (options.memory) mib.setTableSingleCell("hrStorageEntry", 6, [65536], memoryUsedKb);
    sensors.forEach((s, i) => mib.setTableSingleCell("mtxrGaugeEntry", 3, [i + 1], s.value));
    for (const o of optics) {
      mib.setTableSingleCell("mtxrOpticalEntry", 3, [o.ifIndex], o.rxLoss ? 1 : 0);
      mib.setTableSingleCell("mtxrOpticalEntry", 4, [o.ifIndex], o.txFault ? 1 : 0);
      mib.setTableSingleCell("mtxrOpticalEntry", 6, [o.ifIndex], o.temperatureC ?? 0);
      mib.setTableSingleCell("mtxrOpticalEntry", 10, [o.ifIndex], o.rxLoss ? 0 : o.rxPower ?? 0);
    }
    for (const port of ports) {
      const index = [port.ifIndex];
      mib.setTableSingleCell("ifEntry", 8, index, port.up ? 1 : 2);
      mib.setTableSingleCell("ifEntry", 9, index, port.lastChangeTicks);
      mib.setTableSingleCell("ifEntry", 10, index, Number(port.inOctets % BigInt(2 ** 32)));
      mib.setTableSingleCell("ifEntry", 16, index, Number(port.outOctets % BigInt(2 ** 32)));
      mib.setTableSingleCell("ifXEntry", 6, index, counter64(port.inOctets));
      mib.setTableSingleCell("ifXEntry", 10, index, counter64(port.outOctets));
    }
  }

  function start() {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const created = snmp.createAgent({ port: options.port, address, disableAuthorization: false, accessControlModelType: snmp.AccessControlModelType.None }, (error: Error | null) => {
        // Errors for unknown communities arrive here too; they are expected (wrong-credential tests).
        if (error && !settled && /EADDRINUSE|EACCES/.test(String(error))) { settled = true; reject(error); }
      });
      created.getAuthorizer().addCommunity(options.community);
      const mib = created.getMib();
      const scalar = (name: string, oid: string, type: number, value: unknown) => {
        mib.registerProvider({ name, type: snmp.MibProviderType.Scalar, oid, scalarType: type, maxAccess: RO });
        mib.setScalarValue(name, value);
      };
      scalar("sysDescr", "1.3.6.1.2.1.1.1", T.OctetString, options.sysDescr ?? `FiberOps simulated device ${options.sysName}`);
      scalar("sysObjectID", "1.3.6.1.2.1.1.2", T.OID, options.mikrotik ? "1.3.6.1.4.1.14988.1" : "1.3.6.1.4.1.8072.3.2.10");
      scalar("sysUpTime", "1.3.6.1.2.1.1.3", T.TimeTicks, 0);
      scalar("sysName", "1.3.6.1.2.1.1.5", T.OctetString, options.sysName);
      mib.registerProvider({
        name: "ifEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.2.1.2.2.1", maxAccess: snmp.MaxAccess["not-accessible"],
        tableColumns: [
          { number: 1, name: "ifIndex", type: T.Integer, maxAccess: RO },
          { number: 2, name: "ifDescr", type: T.OctetString, maxAccess: RO },
          { number: 3, name: "ifType", type: T.Integer, maxAccess: RO },
          { number: 5, name: "ifSpeed", type: T.Gauge, maxAccess: RO },
          { number: 7, name: "ifAdminStatus", type: T.Integer, maxAccess: RO },
          { number: 8, name: "ifOperStatus", type: T.Integer, maxAccess: RO },
          { number: 9, name: "ifLastChange", type: T.TimeTicks, maxAccess: RO },
          { number: 10, name: "ifInOctets", type: T.Counter, maxAccess: RO },
          { number: 14, name: "ifInErrors", type: T.Counter, maxAccess: RO },
          { number: 16, name: "ifOutOctets", type: T.Counter, maxAccess: RO },
          { number: 20, name: "ifOutErrors", type: T.Counter, maxAccess: RO },
        ],
        tableIndex: [{ columnName: "ifIndex" }],
      });
      mib.registerProvider({
        name: "ifXEntry", tableAugments: "ifEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.2.1.31.1.1.1", maxAccess: snmp.MaxAccess["not-accessible"],
        tableColumns: [
          { number: 1, name: "ifName", type: T.OctetString, maxAccess: RO },
          { number: 6, name: "ifHCInOctets", type: T.Counter64, maxAccess: RO },
          { number: 10, name: "ifHCOutOctets", type: T.Counter64, maxAccess: RO },
          { number: 15, name: "ifHighSpeed", type: T.Gauge, maxAccess: RO },
          { number: 18, name: "ifAlias", type: T.OctetString, maxAccess: RO },
        ],
      });
      if (cpuLoads) {
        // hrProcessorTable is indexed by hrDeviceIndex; a stand-in index column keeps the simulator self-contained.
        mib.registerProvider({
          name: "hrProcessorEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.2.1.25.3.3.1", maxAccess: snmp.MaxAccess["not-accessible"],
          tableColumns: [
            { number: 1, name: "hrProcessorIndex", type: T.Integer, maxAccess: snmp.MaxAccess["not-accessible"] },
            { number: 2, name: "hrProcessorLoad", type: T.Integer, maxAccess: RO },
          ],
          tableIndex: [{ columnName: "hrProcessorIndex" }],
        });
        cpuLoads.forEach((load, i) => mib.addTableRow("hrProcessorEntry", [i + 1, Math.round(load)]));
      }
      if (options.memory) {
        mib.registerProvider({
          name: "hrStorageEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.2.1.25.2.3.1", maxAccess: snmp.MaxAccess["not-accessible"],
          tableColumns: [
            { number: 1, name: "hrStorageIndex", type: T.Integer, maxAccess: RO },
            { number: 2, name: "hrStorageType", type: T.OID, maxAccess: RO },
            { number: 3, name: "hrStorageDescr", type: T.OctetString, maxAccess: RO },
            { number: 4, name: "hrStorageAllocationUnits", type: T.Integer, maxAccess: RO },
            { number: 5, name: "hrStorageSize", type: T.Integer, maxAccess: RO },
            { number: 6, name: "hrStorageUsed", type: T.Integer, maxAccess: RO },
          ],
          tableIndex: [{ columnName: "hrStorageIndex" }],
        });
        // As RouterOS reports it: RAM ("main memory") and flash ("system disk"), 1 KiB units.
        mib.addTableRow("hrStorageEntry", [65536, "1.3.6.1.2.1.25.2.1.2", "main memory", 1024, options.memory.sizeKb, memoryUsedKb]);
        mib.addTableRow("hrStorageEntry", [131072, "1.3.6.1.2.1.25.2.1.4", "system disk", 1024, 131072, 98304]);
      }
      if (options.mikrotik) {
        const na = snmp.MaxAccess["not-accessible"];
        mib.registerProvider({
          name: "mtxrGaugeEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.4.1.14988.1.1.3.100.1", maxAccess: na,
          tableColumns: [
            { number: 1, name: "mtxrGaugeIndex", type: T.Integer, maxAccess: na },
            { number: 2, name: "mtxrGaugeName", type: T.OctetString, maxAccess: RO },
            { number: 3, name: "mtxrGaugeValue", type: T.Integer, maxAccess: RO },
            { number: 4, name: "mtxrGaugeUnit", type: T.Integer, maxAccess: RO },
          ],
          tableIndex: [{ columnName: "mtxrGaugeIndex" }],
        });
        sensors.forEach((s, i) => mib.addTableRow("mtxrGaugeEntry", [i + 1, s.name, s.value, s.unit]));
        mib.registerProvider({
          name: "mtxrOpticalEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.4.1.14988.1.1.19.1.1", maxAccess: na,
          tableColumns: [
            { number: 1, name: "mtxrOpticalIndex", type: T.Integer, maxAccess: na },
            { number: 2, name: "mtxrOpticalName", type: T.OctetString, maxAccess: RO },
            { number: 3, name: "mtxrOpticalRxLoss", type: T.Integer, maxAccess: RO },
            { number: 4, name: "mtxrOpticalTxFault", type: T.Integer, maxAccess: RO },
            { number: 5, name: "mtxrOpticalWavelength", type: T.Gauge, maxAccess: RO },
            { number: 6, name: "mtxrOpticalTemperature", type: T.Gauge, maxAccess: RO },
            { number: 7, name: "mtxrOpticalSupplyVoltage", type: T.Gauge, maxAccess: RO },
            { number: 8, name: "mtxrOpticalTxBiasCurrent", type: T.Gauge, maxAccess: RO },
            { number: 9, name: "mtxrOpticalTxPower", type: T.Integer, maxAccess: RO },
            { number: 10, name: "mtxrOpticalRxPower", type: T.Integer, maxAccess: RO },
            { number: 11, name: "mtxrOpticalVendorName", type: T.OctetString, maxAccess: RO },
            { number: 12, name: "mtxrOpticalVendorSerial", type: T.OctetString, maxAccess: RO },
            { number: 14, name: "mtxrOpticalPartNumber", type: T.OctetString, maxAccess: RO },
          ],
          tableIndex: [{ columnName: "mtxrOpticalIndex" }],
        });
        for (const o of optics) {
          const port = ports.find((p) => p.ifIndex === o.ifIndex);
          mib.addTableRow("mtxrOpticalEntry", [o.ifIndex, port?.name ?? `sfp${o.ifIndex}`, o.rxLoss ? 1 : 0, o.txFault ? 1 : 0, o.wavelength ?? 131000, o.temperatureC ?? 0, o.voltageMv ?? 3300, o.biasMa ?? 0, o.txPower ?? 0, o.rxLoss ? 0 : o.rxPower ?? 0, o.vendor ?? "", o.serial ?? "", o.part ?? ""]);
        }
      }
      if (ports.some((p) => p.mauTypeOid)) {
        mib.registerProvider({
          name: "ifMauEntry", type: snmp.MibProviderType.Table, oid: "1.3.6.1.2.1.26.2.1.1", maxAccess: snmp.MaxAccess["not-accessible"],
          tableColumns: [
            { number: 1, name: "ifMauIfIndex", type: T.Integer, maxAccess: RO },
            { number: 2, name: "ifMauIndex", type: T.Integer, maxAccess: RO },
            { number: 3, name: "ifMauType", type: T.OID, maxAccess: RO },
          ],
          tableIndex: [{ columnName: "ifMauIfIndex" }, { columnName: "ifMauIndex" }],
        });
        for (const port of ports) if (port.mauTypeOid) mib.addTableRow("ifMauEntry", [port.ifIndex, 1, port.mauTypeOid]);
      }
      for (const port of ports) {
        mib.addTableRow("ifEntry", [port.ifIndex, port.name, port.ifType ?? 6, Math.min(port.speedMbps * 1_000_000, 4_294_967_295), 1, port.up ? 1 : 2, port.lastChangeTicks, 0, 0, 0, 0]);
        mib.addTableRow("ifXEntry", [port.ifIndex, port.name, counter64(BigInt(0)), counter64(BigInt(0)), port.speedMbps, port.alias ?? ""]);
      }
      advanceCounters();
      writeValues(mib);
      timer = setInterval(() => { advanceCounters(); writeValues(mib); }, 250);
      // Like a real device, answer with counters as they are at the moment of the request, not as
      // of the last timer tick: a busy machine delays timers, which made measured rates come out low.
      const agentWithMsg = created as unknown as { onMsg: (...args: unknown[]) => unknown };
      const onMsg = agentWithMsg.onMsg.bind(created);
      agentWithMsg.onMsg = (...args: unknown[]) => { advanceCounters(); writeValues(mib); return onMsg(...args); };
      timer.unref();
      agent = created;
      currentMib = mib;
      // Bind errors are reported asynchronously; give the socket a moment.
      setTimeout(() => { if (!settled) { settled = true; resolve(); } }, 50);
    });
  }

  function close() {
    return new Promise<void>((resolve) => {
      if (timer) clearInterval(timer);
      timer = null;
      const current = agent;
      agent = null;
      currentMib = null;
      if (!current) return resolve();
      current.close(() => resolve());
    });
  }

  await start();

  return {
    port: options.port,
    address,
    interfaces: ports,
    setInterfaceUp(ifIndex: number, up: boolean) {
      const port = ports.find((p) => p.ifIndex === ifIndex);
      if (!port || port.up === up) return;
      advanceCounters();
      port.up = up;
      port.lastChangeTicks = ticks();
      if (currentMib) writeValues(currentMib); // visible to the next request at once, as on a real device
    },
    setTraffic(ifIndex: number, inBps: number, outBps: number) {
      const port = ports.find((p) => p.ifIndex === ifIndex);
      if (!port) return;
      advanceCounters();
      port.inBps = inBps;
      port.outBps = outBps;
      if (currentMib) writeValues(currentMib);
    },
    setCpu(loads: number[]) {
      if (!cpuLoads) return;
      cpuLoads = loads.slice(0, cpuLoads.length);
      if (currentMib) writeValues(currentMib);
    },
    setMemoryUsed(usedKb: number) {
      memoryUsedKb = usedKb;
      if (currentMib) writeValues(currentMib);
    },
    /** MikroTik: change a health gauge (raw value, e.g. °C). */
    setSensor(name: string, value: number) {
      const sensor = sensors.find((s) => s.name === name);
      if (!sensor) return;
      sensor.value = value;
      if (currentMib) writeValues(currentMib);
    },
    /** MikroTik: change an SFP's received light (1/1000 dBm), loss of signal or temperature. */
    setOptics(ifIndex: number, change: { rxPower?: number; rxLoss?: boolean; temperatureC?: number }) {
      const o = optics.find((x) => x.ifIndex === ifIndex);
      if (!o) return;
      Object.assign(o, change);
      if (currentMib) writeValues(currentMib);
    },
    /** Stop answering (as if the device lost power or its uplink). */
    unplug: close,
    plugIn: start,
    stop: close,
  };
}

export type SimulatedDevice = Awaited<ReturnType<typeof startSimulatedDevice>>;
