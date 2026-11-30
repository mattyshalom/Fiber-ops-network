import { beforeAll, describe, expect, it } from "vitest";
import { encryptCredentials } from "@/lib/nms/credentials";
import { defaultPollDeps, pollDevice, type PollDeps } from "@/lib/nms/poller";
import type { SnmpInterface, SnmpReading } from "@/lib/nms/snmp";
import { prisma } from "@/lib/prisma";
import { createOrg } from "./helpers";

/**
 * A busy OLT sometimes does not answer the ifXTable walk: port names must not flip to the long
 * ifDescr, and descriptions (aliases) must not be wiped, for that poll (seen on a Huawei MA5800).
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let deviceId = "";
const port = (over: Partial<SnmpInterface>): SnmpInterface => ({
  ifIndex: 4194312192, name: "GPON 0/1/0", alias: "Feeder A", fromIfX: true, ifType: 250, speedMbps: 2500,
  adminStatus: 1, operStatus: 1, lastChange: 0, bits: 64, mauTypeOid: null, ...over,
});
const reading = (p: SnmpInterface): SnmpReading => ({
  sysName: "olt", sysDescr: "Huawei", sysObjectId: null, uptimeSeconds: 1000, uptimeTicks: 100_000, cpuPct: null, memoryPct: null,
  cpuMaxPct: null, diskPct: null, disks: [], sensors: null, optics: [], interfaces: [p],
});
const poll = async (p: SnmpInterface) => {
  await prisma.nmsDevice.update({ where: { id: deviceId }, data: { nextPollAt: new Date() } });
  const deps: PollDeps = { ...defaultPollDeps, ping: async () => ({ ok: true, rttMs: 2, sent: 4, received: 4, lossPct: 0, jitterMs: 0 }), readDevice: async () => reading(p) };
  await pollDevice(deviceId, deps);
  return prisma.nmsInterface.findFirstOrThrow({ where: { deviceId }, select: { name: true, alias: true, speedMbps: true } });
};

beforeAll(async () => {
  a = await createOrg("Port names");
  await prisma.organization.update({ where: { id: a.id }, data: { settings: { nms: { allowedNetworks: ["10.124.0.0/16"] } } } });
  deviceId = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `olt-${a.tag}`, kind: "OLT", managementIp: "10.124.0.1", snmpVersion: "V2C", snmpCredentials: encryptCredentials({ version: "V2C", community: "x" }) } })).id;
});

describe("port names", () => {
  it("keep the known name and description when ifXTable does not answer", async () => {
    expect(await poll(port({}))).toMatchObject({ name: "GPON 0/1/0", alias: "Feeder A" });
    expect(await poll(port({ name: "Huawei-MA5800-V100R018-GPON_UNI 0/1/0", alias: null, fromIfX: false }))).toMatchObject({ name: "GPON 0/1/0", alias: "Feeder A" });
    // When ifXTable answers again, its values win (a renamed description is taken).
    expect(await poll(port({ alias: "Feeder A (Ikeja)" }))).toMatchObject({ name: "GPON 0/1/0", alias: "Feeder A (Ikeja)" });
  });
});
