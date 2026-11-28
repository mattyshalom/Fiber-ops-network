import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { acquireWorkerLease } from "@/lib/worker-lease";
import { prisma } from "@/lib/prisma";

/** One running copy per worker: a second alert sender would send every alert twice. */
describe("worker lease", () => {
  it("refuses a second copy while the first holds the lease, and frees it on release", async () => {
    const name = `test-${randomUUID().slice(0, 8)}`;
    const first = await acquireWorkerLease(name);
    expect(first).not.toBeNull();
    expect(await acquireWorkerLease(name)).toBeNull(); // same process is alive: no takeover
    await first!.release();
    const again = await acquireWorkerLease(name);
    expect(again).not.toBeNull();
    await again!.release();
  });

  it("takes over a lease whose holder stopped renewing, or whose process on this machine is gone", async () => {
    const stale = `test-${randomUUID().slice(0, 8)}`;
    await prisma.$executeRaw`INSERT INTO "NmsWorkerState" ("key", "value", "updatedAt") VALUES (${`lease.${stale}`}, 'elsewhere:1:x', now() - interval '2 minutes')`;
    const a = await acquireWorkerLease(stale);
    expect(a).not.toBeNull();
    await a!.release();

    const dead = `test-${randomUUID().slice(0, 8)}`;
    const { hostname } = await import("node:os");
    await prisma.$executeRaw`INSERT INTO "NmsWorkerState" ("key", "value", "updatedAt") VALUES (${`lease.${dead}`}, ${`${hostname()}:999999:x`}, now())`;
    const b = await acquireWorkerLease(dead);
    expect(b).not.toBeNull();
    await b!.release();

    const busy = `test-${randomUUID().slice(0, 8)}`;
    await prisma.$executeRaw`INSERT INTO "NmsWorkerState" ("key", "value", "updatedAt") VALUES (${`lease.${busy}`}, 'other-server:1:x', now())`;
    expect(await acquireWorkerLease(busy)).toBeNull(); // fresh claim from another machine
  });
});
