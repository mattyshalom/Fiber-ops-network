import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { prisma } from "@/lib/prisma";

/**
 * One running copy per worker. Two copies of the alert sender send every alert twice; two billing
 * workers could act on a subscription twice. A worker claims `lease.<name>` in NmsWorkerState on
 * start and renews it every RENEW_MS; another copy refuses to start while the claim is fresh, and
 * a crashed worker's claim lapses after STALE_S so a new one can take over.
 */
const RENEW_MS = 15_000;
const STALE_S = 45;

export type WorkerLease = { release: () => Promise<void> };

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

async function claim(key: string, holder: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ key: string }>>`
    INSERT INTO "NmsWorkerState" ("key", "value", "updatedAt") VALUES (${key}, ${holder}, now())
    ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now()
    WHERE "NmsWorkerState"."value" = ${holder} OR "NmsWorkerState"."updatedAt" < now() - make_interval(secs => ${STALE_S})
    RETURNING "key"`;
  return rows.length === 1;
}

/** Claim the worker's lease, or return null when another copy is running (the caller should exit). */
export async function acquireWorkerLease(name: string): Promise<WorkerLease | null> {
  const key = `lease.${name}`;
  const holder = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  let held = await claim(key, holder);
  if (!held) {
    // The previous holder on this machine has exited (killed, crashed): take over at once.
    const current = await prisma.nmsWorkerState.findUnique({ where: { key } });
    const [host, pid] = (current?.value ?? "").split(":");
    if (current && host === hostname() && !alive(Number(pid))) {
      const taken = await prisma.nmsWorkerState.updateMany({ where: { key, value: current.value }, data: { value: holder } });
      held = taken.count === 1;
    }
  }
  if (!held) {
    const current = await prisma.nmsWorkerState.findUnique({ where: { key } });
    console.error(`[${name}] Another copy is already running (${current?.value ?? "unknown"}). Stop it first; refusing to start a second one.`);
    return null;
  }
  const timer = setInterval(() => {
    claim(key, holder).then((held) => {
      if (!held) { console.error(`[${name}] Lost the worker lease to another copy; stopping.`); process.exit(1); }
    }).catch((error) => console.error(`[${name}] Could not renew the worker lease:`, error instanceof Error ? error.message : error));
  }, RENEW_MS);
  timer.unref();
  return {
    release: async () => {
      clearInterval(timer);
      await prisma.nmsWorkerState.deleteMany({ where: { key, value: holder } }).catch(() => undefined);
    },
  };
}
