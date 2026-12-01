import { Prisma } from "@prisma/client";
import { JobError } from "@/lib/jobs/service";
import { prisma } from "@/lib/prisma";

/**
 * Actions a technician's phone queued with no signal and sends later (offline job lists, 2026-12-01).
 *
 * Each queued action carries an id made on the phone (header X-Offline-Id). On a weak signal the
 * phone may send an action, lose the answer, and send it again: the second time it gets the first
 * answer back and nothing is done twice (no second "on site", no van stock taken twice).
 *
 * It also carries the moment the technician pressed the button (`at`), so "on site 10:42" is
 * recorded as 10:42, not as the time the signal came back. That time is kept between the job's
 * creation and now (a phone's clock can be wrong).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The phone's id for this action, or null (an ordinary request straight from the screen). */
export function offlineIdOf(request: Request) {
  const id = request.headers.get("x-offline-id")?.trim() ?? "";
  return UUID.test(id) ? id.toLowerCase() : null;
}

/** When it really happened: the phone's time, kept between the job's creation and now. Missing or unreadable: now. */
export function actionTime(raw: unknown, jobCreatedAt: Date, now = new Date()) {
  if (typeof raw !== "string" || !raw) return now;
  const t = new Date(raw);
  if (Number.isNaN(t.getTime())) return now;
  if (t > now) return now;
  return t < jobCreatedAt ? jobCreatedAt : t;
}

type Actor = { id: string; organizationId: string };

/**
 * Run `action` once for this phone id. Without an id it simply runs. A repeat returns the first
 * answer (with `repeated: true`); a failed action leaves no trace, so the phone may try again.
 */
export async function once<T extends object>(actor: Actor, jobId: bigint, kind: string, offlineId: string | null, action: () => Promise<T>): Promise<T & { repeated?: true }> {
  if (!offlineId) return action();
  try {
    await prisma.fieldJobSync.create({ data: { id: offlineId, organizationId: actor.organizationId, userId: actor.id, jobId, kind } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    const seen = await prisma.fieldJobSync.findUnique({ where: { id: offlineId } });
    if (!seen || seen.organizationId !== actor.organizationId || seen.userId !== actor.id || seen.jobId !== jobId || seen.kind !== kind) throw new JobError("This change was already sent for something else.", 409);
    // Still being done by the first attempt, or its answer was not kept: it was received.
    return { ...((seen.result ?? { ok: true }) as T), repeated: true };
  }
  try {
    const result = await action();
    await prisma.fieldJobSync.update({ where: { id: offlineId }, data: { result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue } });
    return result;
  } catch (error) {
    await prisma.fieldJobSync.delete({ where: { id: offlineId } }).catch(() => {});
    throw error;
  }
}

/** Queued actions are remembered 30 days (called by the notifier's daily tidy-up, or any job read). */
export async function forgetOldSyncs(now = new Date()) {
  return (await prisma.fieldJobSync.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 30 * 86_400_000) } } })).count;
}
