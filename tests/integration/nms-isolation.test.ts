import { beforeAll, describe, expect, it } from "vitest";
import { pollerIsolatedSince, probeManagementNetwork, saveIsolation, START } from "@/lib/nms/isolation";
import { prisma } from "@/lib/prisma";
import { createOrg } from "./helpers";

/** The poller's own reachability check (2026-12-02): which devices it pings, and the banner record. */
let ips: string[] = [];
beforeAll(async () => {
  const a = await createOrg("Isolation");
  const n = Math.floor(Math.random() * 200) + 20;
  ips = [`10.250.${n}.1`, `10.250.${n}.2`, `10.250.${n}.3`];
  const device = (ip: string, extra: object = {}) => prisma.nmsDevice.create({ data: { organizationId: a.id, name: `D ${ip}`, kind: "ROUTER", managementIp: ip, ...extra } });
  await device(ips[0]); await device(ips[1]);
  await device(ips[2], { pingEnabled: false }); // not pinged
});

describe("poller isolation", () => {
  it("pings enabled, ping-on devices; one answer is enough", async () => {
    const asked: string[] = [];
    const none = await probeManagementNetwork(async (ip) => { asked.push(ip); return { ok: false, rttMs: null }; });
    expect(asked).toEqual(expect.arrayContaining([ips[0], ips[1]]));
    expect(asked).not.toContain(ips[2]);
    expect(none.replies).toBe(0);
    const some = await probeManagementNetwork(async (ip) => ({ ok: ip === ips[1], rttMs: ip === ips[1] ? 1 : null }));
    expect(some.replies).toBe(1);
  });

  it("the banner shows while the poller keeps the record fresh, not after it stops", async () => {
    const since = new Date();
    await saveIsolation({ isolated: true, misses: 2, since });
    expect((await pollerIsolatedSince())?.toISOString()).toBe(since.toISOString());
    expect(await pollerIsolatedSince(new Date(Date.now() + 5 * 60_000))).toBeNull();
    await saveIsolation(START);
    expect(await pollerIsolatedSince()).toBeNull();
  });
});
