import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { startSimulatedDevice, type SimulatedDevice, type SimulatedDeviceOptions, type SimulatedInterface } from "@/lib/nms/simulator";

/**
 * Simulated network for trying the NMS without real equipment (SNMPv2c on
 * 127.0.0.1, ports 16101+). Development and demos only.
 *
 *   npm run nms-simulator                     # starts the devices, writes nms-simulator-devices.csv
 *   then: allow 127.0.0.0/8 in Network monitoring settings, import the CSV, run npm run nms-poller
 *
 * Commands while running:
 *   list                       devices and ports
 *   down <device> <ifIndex>    take a port down          up <device> <ifIndex>
 *   unplug <device>            stop answering             plug <device>
 *   quit
 */
const community = process.env.NMS_SIM_COMMUNITY || "fiberops-sim";
const basePort = Number(process.env.NMS_SIM_BASE_PORT) || 16101;
const csvPath = process.env.NMS_SIM_CSV || "nms-simulator-devices.csv";

const gbps = (value: number) => value * 1_000_000_000;
const mbps = (value: number) => value * 1_000_000;
const access = (count: number, prefix: string): SimulatedInterface[] =>
  Array.from({ length: count }, (_, i) => ({ name: `${prefix}${i + 2}`, speedMbps: 1000, inBps: mbps(20 + ((i * 37) % 180)), outBps: mbps(5 + ((i * 13) % 60)), up: i % 7 !== 6 }));

// Port names follow the vendors' conventions so port-type detection has something to show:
// MikroTik CCR (sfp28-*, sfp-sfpplus*, ether*), a VLAN, copper and SFP access ports (one
// reporting its transceiver through MAU-MIB), and GPON ports (ifType 250) on the OLT.
const NETWORK: Array<{ name: string; kind: string; parent?: string; vendor: string; model: string; interfaces: SimulatedInterface[]; mikrotik?: SimulatedDeviceOptions["mikrotik"] }> = [
  { name: "sim-core-1", kind: "router", vendor: "Simulated", model: "CCR-style core router",
    // Answers as RouterOS with health and SFP diagnostics, in the layout of a real CCR2004 walk.
    // sfp-sfpplus2 receives weak light, to show the low-light alarm.
    mikrotik: {
      sensors: [{ name: "cpu-temperature", value: 44, unit: 1 }],
      optics: [
        { ifIndex: 1, wavelength: 131000, temperatureC: 41, voltageMv: 3291, biasMa: 34, txPower: -1210, rxPower: -3140, vendor: "FS", serial: "SIM28A", part: "SFP28-25GLR-31" },
        { ifIndex: 2, wavelength: 131000, temperatureC: 43, voltageMv: 3288, biasMa: 33, txPower: -1380, rxPower: -4420, vendor: "FS", serial: "SIM28B", part: "SFP28-25GLR-31" },
        { ifIndex: 3, wavelength: 131000, temperatureC: 39, voltageMv: 3269, biasMa: 17, txPower: -6127, rxPower: -6038, vendor: "HG GENUINE", serial: "SIMPLUS1", part: "MXPD-243S" },
        { ifIndex: 4, wavelength: 131000, temperatureC: 49, voltageMv: 3289, biasMa: 29, txPower: -2850, rxPower: -18620, vendor: "OEM", serial: "SIMPLUS2", part: "SFP+LR-10G-20KM" },
      ],
    },
    interfaces: [
    { name: "sfp28-1", alias: "Upstream transit A", speedMbps: 25000, inBps: gbps(3.2), outBps: gbps(0.6) },
    { name: "sfp28-2", alias: "Upstream transit B", speedMbps: 25000, inBps: gbps(1.1), outBps: gbps(0.3) },
    { name: "sfp-sfpplus1", alias: "To sim-agg-1", speedMbps: 10000, inBps: gbps(0.7), outBps: gbps(2.9) },
    { name: "sfp-sfpplus2", alias: "To sim-agg-2", speedMbps: 10000, inBps: gbps(0.4), outBps: gbps(1.4) },
    { name: "ether1", alias: "Management", speedMbps: 1000, inBps: mbps(2), outBps: mbps(1) },
    { name: "vlan100", alias: "Customer VLAN", speedMbps: 10000, inBps: gbps(0.6), outBps: gbps(2.5), ifType: 135 },
  ] },
  { name: "sim-agg-1", kind: "switch", parent: "sim-core-1", vendor: "Simulated", model: "Aggregation switch", interfaces: [
    { name: "sfp-sfpplus1", alias: "Uplink to sim-core-1", speedMbps: 10000, inBps: gbps(2.9), outBps: gbps(0.7) },
    { name: "sfp-sfpplus2", alias: "To sim-olt-1", speedMbps: 10000, inBps: gbps(0.5), outBps: gbps(2.4), mauTypeOid: "1.3.6.1.2.1.26.4.35" },
    ...access(10, "ether"),
  ] },
  { name: "sim-agg-2", kind: "switch", parent: "sim-core-1", vendor: "Simulated", model: "Aggregation switch", interfaces: [
    { name: "sfp-sfpplus1", alias: "Uplink to sim-core-1", speedMbps: 10000, inBps: gbps(1.4), outBps: gbps(0.4) },
    // Busy enough to cross the 85 % utilisation mark.
    { name: "sfp-sfpplus2", alias: "Copper SFP module, to a business customer", speedMbps: 1000, inBps: mbps(880), outBps: mbps(120), mauTypeOid: "1.3.6.1.2.1.26.4.30" },
    ...access(12, "ether"),
  ] },
  { name: "sim-olt-1", kind: "olt", parent: "sim-agg-1", vendor: "Simulated", model: "GPON OLT", interfaces: [
    { name: "uplink-0/9/0", alias: "Uplink to sim-agg-1", speedMbps: 10000, inBps: gbps(2.4), outBps: gbps(0.5) },
    ...Array.from({ length: 8 }, (_, i) => ({ name: `0/1/${i}`, alias: `PON ${i}`, speedMbps: 2500, inBps: mbps(40 + i * 15), outBps: mbps(250 + i * 40), ifType: 250 })),
  ] },
];

async function main() {
  const devices = new Map<string, SimulatedDevice>();
  for (const [index, spec] of NETWORK.entries()) {
    // Four processors at 10–40 % and 4 GiB of RAM about half used, as a small core router reports them.
    devices.set(spec.name, await startSimulatedDevice({ port: basePort + index, community, sysName: spec.name, sysDescr: `${spec.vendor} ${spec.model} (FiberOps simulator)`, interfaces: spec.interfaces, mikrotik: spec.mikrotik, cpuLoads: [12, 18, 25, 31], memory: { sizeKb: 4_194_304, usedKb: 1_900_000 + index * 250_000 } }));
  }
  const csv = ["name,kind,ip,ping,snmp,community,snmp_port,vendor,model,parent,poll_seconds",
    ...NETWORK.map((spec, index) => [spec.name, spec.kind, "127.0.0.1", "no", "v2c", community, basePort + index, spec.vendor, spec.model, spec.parent ?? "", 30].join(","))].join("\n") + "\n";
  writeFileSync(csvPath, csv);
  console.info(`Simulating ${devices.size} devices on 127.0.0.1:${basePort}-${basePort + devices.size - 1} (SNMPv2c community "${community}").`);
  console.info(`Import ${csvPath} in Network monitoring (allow 127.0.0.0/8 first). Ping is off: every simulated device shares 127.0.0.1.`);
  console.info('Commands: list | down <device> <ifIndex> | up <device> <ifIndex> | light <device> <ifIndex> <dBm|none> | temp <device> <°C> | unplug <device> | plug <device> | quit');

  // Traffic drifts a little so graphs move.
  const drift = setInterval(() => {
    for (const [name, device] of devices) {
      const spec = NETWORK.find((n) => n.name === name)!;
      spec.interfaces.forEach((item, i) => {
        const factor = 0.8 + Math.random() * 0.4;
        device.setTraffic(i + 1, (item.inBps ?? 0) * factor, (item.outBps ?? 0) * factor);
      });
      device.setCpu(Array.from({ length: 4 }, () => 10 + Math.random() * 30));
    }
  }, 15_000);

  const unplugged = new Set<string>();
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    const [command, name, ifIndexText, valueText] = line.trim().split(/\s+/);
    const device = name ? devices.get(name) : undefined;
    try {
      if (command === "list") {
        for (const [deviceName, d] of devices) console.info(`${deviceName}${unplugged.has(deviceName) ? " (unplugged)" : ""} :${d.port}  ${d.interfaces.map((p) => `${p.ifIndex}:${p.name}${p.up ? "" : "(down)"}`).join("  ")}`);
      } else if ((command === "down" || command === "up") && device && ifIndexText) {
        device.setInterfaceUp(Number(ifIndexText), command === "up");
        console.info(`${name} port ${ifIndexText} ${command}.`);
      } else if (command === "light" && device && ifIndexText && valueText) {
        // MikroTik devices only: received light in dBm, or "none" for loss of signal (a cut fibre).
        if (valueText === "none") device.setOptics(Number(ifIndexText), { rxLoss: true });
        else device.setOptics(Number(ifIndexText), { rxLoss: false, rxPower: Math.round(Number(valueText) * 1000) });
        console.info(`${name} port ${ifIndexText} receiving ${valueText === "none" ? "no light" : `${valueText} dBm`}.`);
      } else if (command === "temp" && device && ifIndexText) {
        device.setSensor("cpu-temperature", Number(ifIndexText));
        console.info(`${name} CPU temperature ${ifIndexText} °C.`);
      } else if (command === "unplug" && device) {
        await device.unplug(); unplugged.add(name);
        console.info(`${name} stopped answering.`);
      } else if (command === "plug" && device) {
        await device.plugIn(); unplugged.delete(name);
        console.info(`${name} answering again.`);
      } else if (command === "quit" || command === "exit") {
        break;
      } else if (command) {
        console.info("Unknown command or device. Try: list");
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
    }
  }
  clearInterval(drift);
  for (const device of devices.values()) await device.stop();
  process.exit(0);
}

main().catch((error) => { console.error(error); process.exit(1); });
