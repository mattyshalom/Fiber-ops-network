/**
 * Simulated network for the NMS load test (scripts/perf/nms-load.ts starts this in
 * its own process so the agents do not compete with the poller being measured).
 * Prints one JSON line {"ready": true, "devices": [...]} once every agent is listening.
 *
 *   NMS_LOAD_SCALE=2 NMS_LOAD_BASE_PORT=21000 npx tsx scripts/perf/nms-load-sim.ts
 */
import { startSimulatedDevice, type SimulatedInterface } from "@/lib/nms/simulator";

const scale = Math.max(1, Number(process.env.NMS_LOAD_SCALE) || 2);
const basePort = Number(process.env.NMS_LOAD_BASE_PORT) || 21000;
const community = process.env.NMS_LOAD_COMMUNITY || "load-test-ro";
const gbps = (v: number) => v * 1e9;

// Today's network (docs/p7-nms.md §2): 5 routers, 20 switches, 6 OLTs; multiplied by the scale.
const router = (): SimulatedInterface[] => [
  ...Array.from({ length: 4 }, (_, i) => ({ name: `sfp-sfpplus${i + 1}`, speedMbps: 10_000, inBps: gbps(0.5 + i * 0.4), outBps: gbps(0.3 + i * 0.2) })),
  ...Array.from({ length: 16 }, (_, i) => ({ name: `ether${i + 1}`, speedMbps: 1000, inBps: 5e7, outBps: 2e7, up: i % 5 !== 4 })),
  { name: "bridge-lan", speedMbps: 10_000, ifType: 209 }, { name: "vlan100", speedMbps: 10_000, ifType: 135 },
  { name: "vlan200", speedMbps: 10_000, ifType: 135 }, { name: "lo", speedMbps: 0, ifType: 24 },
];
const sw = (): SimulatedInterface[] => [
  ...Array.from({ length: 4 }, (_, i) => ({ name: `sfp-sfpplus${i + 1}`, speedMbps: 10_000, inBps: gbps(0.8), outBps: gbps(1.2) })),
  ...Array.from({ length: 24 }, (_, i) => ({ name: `ether${i + 1}`, speedMbps: 1000, inBps: 3e7, outBps: 1e7, up: i % 6 !== 5 })),
];
const olt = (): SimulatedInterface[] => [
  ...Array.from({ length: 4 }, (_, i) => ({ name: `uplink-0/9/${i}`, speedMbps: 10_000, inBps: gbps(1.5), outBps: gbps(0.4) })),
  ...Array.from({ length: 16 }, (_, i) => ({ name: `0/1/${i}`, speedMbps: 2500, inBps: 1e8, outBps: 6e8, ifType: 250 })),
];

const specs = [
  ...Array.from({ length: 5 * scale }, (_, i) => ({ name: `load-router-${i + 1}`, kind: "ROUTER", interfaces: router(), mikrotik: true })),
  ...Array.from({ length: 20 * scale }, (_, i) => ({ name: `load-switch-${i + 1}`, kind: "SWITCH", interfaces: sw(), mikrotik: false })),
  ...Array.from({ length: 6 * scale }, (_, i) => ({ name: `load-olt-${i + 1}`, kind: "OLT", interfaces: olt(), mikrotik: false })),
];

async function main() {
  const devices = [];
  for (const [index, spec] of specs.entries()) {
    const port = basePort + index;
    await startSimulatedDevice({
      port, community, sysName: spec.name, interfaces: spec.interfaces, cpuLoads: [15, 22, 30, 18], memory: { sizeKb: 4_194_304, usedKb: 1_500_000 },
      ...(spec.mikrotik ? { mikrotik: {
        sensors: [{ name: "cpu-temperature", value: 46, unit: 1 }],
        optics: [1, 2, 3, 4].map((ifIndex) => ({ ifIndex, wavelength: 131000, temperatureC: 40, voltageMv: 3280, biasMa: 20, txPower: -2500, rxPower: -6000 - ifIndex * 500, vendor: "SIM", serial: `L${index}-${ifIndex}`, part: "SFP+LR" })),
      } } : {}),
    });
    devices.push({ name: spec.name, kind: spec.kind, port, interfaces: spec.interfaces.length });
  }
  process.stdout.write(`${JSON.stringify({ ready: true, community, devices })}\n`);
  // Stay up until the parent stops us.
  setInterval(() => {}, 1 << 30);
}

main().catch((error) => { console.error(error); process.exit(1); });
