import type { Prisma, RadiusActionKind, SubscriptionStatus } from "@prisma/client";
import { sendDynamicAuth, type CoaOutcome, type CoaSession, type CoaTarget } from "@/lib/billing/coa";
import { restoreAddress, suspendAddress, type RouterApi } from "@/lib/billing/routeros";
import { moduleWhere } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/webhooks/crypto";

/**
 * Telling the routers (docs/p9-billing.md §3, slice B2). A subscriber change
 * queues RadiusActions in the same transaction; they are tried at once and
 * retried by billing-worker (10 s, 30 s, 1 min, 5 min, 15 min, then FAILED).
 *
 * PPPoE: a change of what RADIUS answers (live ↔ walled garden ↔ off, fixed
 * address) drops the session (Disconnect-Request) so the router re-dials and
 * gets the new answer; a plan change on a live session changes its speed in
 * place (CoA), falling back to a disconnect if the router refuses.
 * Static IP: the address goes into or out of the router's fo-suspended list.
 */

type Category = "LIVE" | "GARDEN" | "OFF";
const category = (s: SubscriptionStatus): Category => (s === "ACTIVE" || s === "GRACE" ? "LIVE" : s === "SUSPENDED" ? "GARDEN" : "OFF");
export const isLive = (s: SubscriptionStatus) => category(s) === "LIVE";

type State = { accessType: "PPPOE" | "STATIC"; status: SubscriptionStatus; planId: string; staticIp: string | null };
/** What the routers must be told when a subscription goes from `before` to `after` (pure). */
export function actionsFor(before: State | null, after: State): RadiusActionKind[] {
  if (after.accessType === "STATIC") {
    const was = before ? category(before.status) : null;
    const now = category(after.status);
    if (was === null) return now === "LIVE" ? [] : ["STATIC_SUSPEND"];
    if ((was === "LIVE") !== (now === "LIVE") || (before!.staticIp !== after.staticIp && now !== "LIVE")) return [now === "LIVE" ? "STATIC_RESTORE" : "STATIC_SUSPEND"];
    return [];
  }
  if (!before) return [];
  if (category(before.status) !== category(after.status)) return ["DISCONNECT"];
  if (before.staticIp !== after.staticIp && after.status !== "TERMINATED") return ["DISCONNECT"];
  if (before.planId !== after.planId && isLive(after.status)) return ["COA"];
  return [];
}

export async function enqueue(tx: Prisma.TransactionClient, organizationId: string, subscriptionId: string, kinds: RadiusActionKind[], reason: string | null) {
  if (!kinds.length) return;
  // A newer instruction replaces older pending ones of the same family.
  const family: RadiusActionKind[] = kinds.some((k) => k.startsWith("STATIC")) ? ["STATIC_SUSPEND", "STATIC_RESTORE"] : kinds.includes("DISCONNECT") ? ["DISCONNECT", "COA"] : ["COA"];
  await tx.radiusAction.updateMany({ where: { subscriptionId, status: "PENDING", kind: { in: family } }, data: { status: "DONE", result: "Replaced by a newer change", doneAt: new Date() } });
  // Due at once by the app's clock (the database clock may run slightly ahead of it).
  const due = new Date(Date.now() - 1000);
  await tx.radiusAction.createMany({ data: kinds.map((kind) => ({ organizationId, subscriptionId, kind, reason, nextAttemptAt: due })) });
}

const BACKOFF_S = [10, 30, 60, 300, 900];
const LEASE_MS = 60_000;

export type EnforceDeps = {
  send: (kind: "DISCONNECT" | "COA", target: CoaTarget, session: CoaSession, options: { rateLimit?: string; timeoutMs?: number; tries?: number }) => Promise<CoaOutcome>;
  suspend: typeof suspendAddress; restore: typeof restoreAddress; now: () => Date;
  timeoutMs?: number; tries?: number;
};
export const defaultDeps: EnforceDeps = { send: sendDynamicAuth, suspend: suspendAddress, restore: restoreAddress, now: () => new Date() };

type OpenSession = { sessionId: string; nas: string; framedIp: string | null };
const openSessionsOf = (username: string) => prisma.$queryRaw<OpenSession[]>`
  SELECT acctsessionid AS "sessionId", host(nasipaddress) AS nas, host(framedipaddress) AS "framedIp"
    FROM radius.radacct WHERE username = ${username} AND acctstoptime IS NULL ORDER BY acctstarttime`;

/** Claim (lease) and carry out one action. Returns its final state. */
export async function processAction(id: bigint, deps: EnforceDeps = defaultDeps) {
  const now = deps.now();
  const claimed = await prisma.radiusAction.updateMany({ where: { id, status: "PENDING", nextAttemptAt: { lte: now } }, data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 } } });
  if (!claimed.count) return prisma.radiusAction.findUnique({ where: { id } });
  const action = await prisma.radiusAction.findUniqueOrThrow({
    where: { id },
    include: { subscription: { select: { id: true, organizationId: true, username: true, staticIp: true, status: true, customer: { select: { accountRef: true, name: true } }, plan: { select: { downloadKbps: true, uploadKbps: true } },
      nas: { select: { name: true, ipAddress: true, secret: true, coaPort: true, apiUrl: true, apiUser: true, apiSecret: true, apiInsecureTls: true } } } } },
  });
  const sub = action.subscription;
  let result: string; let retry: string | null = null;
  try {
    if (action.kind === "DISCONNECT" || action.kind === "COA") {
      if (!sub.username) throw new Error("No PPPoE user name.");
      const sessions = await openSessionsOf(sub.username);
      if (!sessions.length) {
        result = "Not online: the change applies when the customer's router next connects";
      } else {
        const done: string[] = [];
        for (const s of sessions) {
          const nas = await prisma.radiusNas.findFirst({ where: { organizationId: sub.organizationId, ipAddress: s.nas }, select: { name: true, ipAddress: true, secret: true, coaPort: true } }) ?? sub.nas;
          if (!nas) { retry = `Router ${s.nas} is not registered under RADIUS routers.`; continue; }
          const target = { host: nas.ipAddress, port: nas.coaPort, secret: nas.secret };
          const session = { username: sub.username, sessionId: s.sessionId, framedIp: s.framedIp };
          const options = { timeoutMs: deps.timeoutMs, tries: deps.tries };
          let outcome = action.kind === "COA"
            ? await deps.send("COA", target, session, { ...options, rateLimit: `${sub.plan.uploadKbps}k/${sub.plan.downloadKbps}k` })
            : await deps.send("DISCONNECT", target, session, options);
          let how = action.kind === "COA" ? "speed changed" : "disconnected";
          if (!outcome.ok && action.kind === "COA" && outcome.reason === "NAK" && outcome.errorCause !== 503) {
            outcome = await deps.send("DISCONNECT", target, session, options); how = "disconnected (the router refused a live speed change)";
          }
          if (outcome.ok) done.push(`${how} on ${nas.name}`);
          else if (outcome.reason === "NAK" && outcome.errorCause === 503) {
            // The router no longer has this session: close the stale record so online status and one-session checks are right.
            await prisma.$executeRaw`UPDATE radius.radacct SET acctstoptime = now(), acctterminatecause = 'Stale-Session' WHERE username = ${sub.username} AND acctsessionid = ${s.sessionId} AND acctstoptime IS NULL`;
            done.push(`session already gone on ${nas.name} (record closed)`);
          } else retry = outcome.text;
        }
        result = done.length ? `${done.length === 1 ? "Session" : `${done.length} sessions`}: ${done.join("; ")}` : "";
      }
    } else {
      const nas = sub.nas;
      if (!sub.staticIp) throw new Error("The static link has no address.");
      if (!nas?.apiUrl || !nas.apiUser || !nas.apiSecret) throw new Error(`Set the RouterOS API login for ${nas?.name ?? "the subscriber's router"} (RADIUS routers) so static links can be suspended.`);
      const api: RouterApi = { url: nas.apiUrl, user: nas.apiUser, password: decryptSecret(nas.apiSecret), insecureTls: nas.apiInsecureTls };
      result = action.kind === "STATIC_SUSPEND" ? await deps.suspend(api, sub.staticIp, `FiberOps ${sub.customer.accountRef} ${sub.customer.name}`) : await deps.restore(api, sub.staticIp);
      result = `${result} on ${nas.name}`;
    }
  } catch (error) {
    retry = error instanceof Error ? error.message : "Failed.";
    result = "";
  }

  const attempts = action.attempts;
  if (!retry) {
    await prisma.$transaction([
      prisma.radiusAction.update({ where: { id }, data: { status: "DONE", result, lastError: null, doneAt: now } }),
      prisma.subscriptionEvent.create({ data: { organizationId: sub.organizationId, subscriptionId: sub.id, kind: "ROUTER", reason: result } }),
    ]);
  } else if (attempts >= BACKOFF_S.length + 1) {
    await prisma.$transaction([
      prisma.radiusAction.update({ where: { id }, data: { status: "FAILED", lastError: retry, result: result || null, doneAt: now } }),
      prisma.subscriptionEvent.create({ data: { organizationId: sub.organizationId, subscriptionId: sub.id, kind: "ROUTER", reason: `Gave up after ${attempts} tries: ${retry}` } }),
    ]);
  } else {
    await prisma.radiusAction.update({ where: { id }, data: { lastError: retry, result: result || null, nextAttemptAt: new Date(now.getTime() + BACKOFF_S[attempts - 1] * 1000) } });
  }
  return prisma.radiusAction.findUnique({ where: { id } });
}

/** Try a subscriber's due actions now (after a change in the app); quick, the worker retries. */
export async function runForSubscription(subscriptionId: string, deps: EnforceDeps = { ...defaultDeps, timeoutMs: 1500, tries: 2 }) {
  const due = await prisma.radiusAction.findMany({ where: { subscriptionId, status: "PENDING", nextAttemptAt: { lte: deps.now() } }, select: { id: true }, orderBy: { id: "asc" } });
  const out = [];
  for (const a of due) out.push(await processAction(a.id, deps));
  return out.filter(Boolean).map((a) => ({ kind: a!.kind, status: a!.status, result: a!.result, lastError: a!.lastError }));
}

/** billing-worker: every due action, a few at a time (optionally one organization's only). */
export async function runDue(limit = 50, deps: EnforceDeps = defaultDeps, organizationId?: string) {
  const due = await prisma.radiusAction.findMany({ where: { status: "PENDING", nextAttemptAt: { lte: deps.now() }, organization: moduleWhere("subscribers"), ...(organizationId ? { organizationId } : {}) }, select: { id: true }, orderBy: { nextAttemptAt: "asc" }, take: limit });
  let done = 0;
  for (let i = 0; i < due.length; i += 8) {
    const batch = await Promise.all(due.slice(i, i + 8).map((a) => processAction(a.id, deps)));
    done += batch.filter((a) => a && a.status !== "PENDING").length;
  }
  return { due: due.length, finished: done };
}

/** Words for the UI. */
export const ACTION_TEXT: Record<RadiusActionKind, string> = { DISCONNECT: "Disconnect", COA: "Speed change", STATIC_SUSPEND: "Block static IP", STATIC_RESTORE: "Unblock static IP" };
