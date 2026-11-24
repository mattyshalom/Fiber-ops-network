import { NextResponse } from "next/server";
import { AUDIT } from "@/lib/audit-events";
import { openSessions, requireBilling, subscriptionSelect, updateSubscriptionSchema, UUID } from "@/lib/billing/api";
import { actionsFor, enqueue, runForSubscription } from "@/lib/billing/enforce";
import { recordEvent } from "@/lib/billing/subscriptions";
import { prisma } from "@/lib/prisma";

type Context = { params: Promise<{ id: string }> };

/** GET /api/billing/subscriptions/:id — the subscriber, their history, online session and recent sessions. */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  const sub = await prisma.subscription.findFirst({
    where: { id, organizationId: session.organizationId },
    select: { ...subscriptionSelect, events: { orderBy: { at: "desc" }, take: 50, select: { id: true, kind: true, fromStatus: true, toStatus: true, reason: true, at: true } },
      actions: { orderBy: { id: "desc" }, take: 10, select: { id: true, kind: true, status: true, reason: true, attempts: true, lastError: true, result: true, createdAt: true, doneAt: true, nextAttemptAt: true } } },
  });
  if (!sub) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  const actors = await prisma.subscriptionEvent.findMany({ where: { subscriptionId: id, actorId: { not: null } }, select: { id: true, actorId: true }, take: 50, orderBy: { at: "desc" } });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(actors.map((a) => a.actorId!))] } }, select: { id: true, displayName: true } });
  const actorOf = new Map(actors.map((a) => [a.id.toString(), users.find((u) => u.id === a.actorId)?.displayName ?? null]));
  const sessions = sub.username ? await prisma.$queryRaw<Array<{ start: Date | null; stop: Date | null; ip: string | null; nas: string; down: bigint | null; up: bigint | null; cause: string | null }>>`
    SELECT acctstarttime AS start, acctstoptime AS stop, host(framedipaddress) AS ip, host(nasipaddress) AS nas, acctoutputoctets AS down, acctinputoctets AS up, acctterminatecause AS cause
      FROM radius.radacct WHERE username = ${sub.username} ORDER BY acctstarttime DESC NULLS LAST LIMIT 20` : [];
  const logins = sub.username ? await prisma.$queryRaw<Array<{ at: Date; reply: string }>>`
    SELECT authdate AS at, reply FROM radius.radpostauth WHERE username = ${sub.username} ORDER BY authdate DESC LIMIT 10` : [];
  const online = sub.username ? (await openSessions([sub.username])).get(sub.username) ?? null : null;
  // The customer's ONT on an OLT (docs/p7-nms.md §26–27): fibre status and light, for support.
  const ont = await prisma.nmsOnt.findFirst({ where: { customerId: sub.customer.id, status: { not: "REMOVED" } }, orderBy: { updatedAt: "desc" },
    select: { ontId: true, ponIfIndex: true, serial: true, status: true, statusSince: true, lastDownCause: true, rxDbm: true, lightAt: true, device: { select: { id: true, name: true } } } })
    .then(async (o) => {
      if (!o) return null;
      const port = await prisma.nmsInterface.findFirst({ where: { deviceId: o.device.id, ifIndex: o.ponIfIndex }, select: { name: true } });
      return { olt: o.device.name, port: port?.name ?? null, ontId: o.ontId, serial: o.serial, status: o.status, since: o.statusSince, cause: o.lastDownCause, rxDbm: o.rxDbm, lightAt: o.lightAt };
    });
  return NextResponse.json({
    ...sub,
    events: sub.events.map((e) => ({ ...e, id: e.id.toString(), actor: actorOf.get(e.id.toString()) ?? null })),
    actions: sub.actions.map((a) => ({ ...a, id: a.id.toString() })),
    online: online ? { ip: online.ip, nas: online.nas, since: online.since } : null,
    ont,
    sessions: sessions.map((s) => ({ ...s, down: Number(s.down ?? 0), up: Number(s.up ?? 0) })),
    logins,
  });
}

/** PATCH /api/billing/subscriptions/:id — change plan, status, paid-up date, address, router or flags (with a reason). */
export async function PATCH(request: Request, { params }: Context) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  const parsed = updateSubscriptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid change." }, { status: 400 });
  const { reason, ...changes } = parsed.data;
  if (!Object.keys(changes).length) return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
  const existing = await prisma.subscription.findFirst({ where: { id, organizationId: session.organizationId }, include: { customer: { select: { accountRef: true, name: true } }, plan: { select: { name: true } } } });
  if (!existing) return NextResponse.json({ error: "Subscriber not found." }, { status: 404 });
  if (existing.status === "TERMINATED" && changes.status !== undefined && changes.status !== "TERMINATED") {
    return NextResponse.json({ error: "A terminated service cannot be reopened; add a new subscription." }, { status: 409 });
  }
  if (changes.planId && !await prisma.billingPlan.findFirst({ where: { id: changes.planId, organizationId: session.organizationId, active: true } })) return NextResponse.json({ error: "Choose an active plan." }, { status: 404 });
  if (changes.nasId && !await prisma.radiusNas.findFirst({ where: { id: changes.nasId, organizationId: session.organizationId } })) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  if (changes.staticIp && changes.staticIp !== existing.staticIp && await prisma.subscription.findFirst({ where: { organizationId: session.organizationId, staticIp: changes.staticIp, status: { not: "TERMINATED" }, id: { not: id } } })) {
    return NextResponse.json({ error: `${changes.staticIp} is already given to another subscriber.` }, { status: 409 });
  }
  const statusChanged = changes.status !== undefined && changes.status !== existing.status;
  const label = `${existing.customer.accountRef} · ${existing.customer.name}`;
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.subscription.update({ where: { id }, data: { ...changes, ...(statusChanged ? { statusChangedAt: new Date() } : {}) }, select: subscriptionSelect });
    const actor = { organizationId: session.organizationId, id: session.id };
    if (statusChanged) await recordEvent(tx, actor, id, "STATUS", { fromStatus: existing.status, toStatus: changes.status!, reason });
    if (changes.planId && changes.planId !== existing.planId) await recordEvent(tx, actor, id, "PLAN", { reason: `${existing.plan.name} → ${row.plan.name}${reason ? ` · ${reason}` : ""}` });
    if (changes.paidUntil !== undefined && String(changes.paidUntil) !== String(existing.paidUntil)) await recordEvent(tx, actor, id, "PAID_UNTIL", { reason: `${changes.paidUntil ? changes.paidUntil.toISOString().slice(0, 10) : "cleared"}${reason ? ` · ${reason}` : ""}` });
    const other = Object.keys(changes).filter((k) => !["status", "planId", "paidUntil"].includes(k));
    if (other.length) await recordEvent(tx, actor, id, "EDITED", { reason: `${other.join(", ")}${reason ? ` · ${reason}` : ""}` });
    await enqueue(tx, session.organizationId, id, actionsFor(existing, { accessType: existing.accessType, status: row.status, planId: row.plan.id, staticIp: row.staticIp }), reason ?? null);
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.SUBSCRIPTION_CHANGED, entityType: "Subscription", entityId: id,
      details: { label: `${label}: ${Object.keys(changes).join(", ")} changed${reason ? ` (${reason})` : ""}`, changes: JSON.parse(JSON.stringify(changes)), from: { status: existing.status, planId: existing.planId } } } });
    return row;
  });
  const router = await runForSubscription(id);
  return NextResponse.json({ subscription: updated, router });
}
