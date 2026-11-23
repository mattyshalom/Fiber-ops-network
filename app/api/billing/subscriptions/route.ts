import { NextResponse } from "next/server";
import type { Prisma, SubscriptionStatus } from "@prisma/client";
import { AUDIT } from "@/lib/audit-events";
import { createSubscriptionSchema, openSessions, requireBilling, subscriptionSelect, usageSince, usernameFor } from "@/lib/billing/api";
import { actionsFor, enqueue, runForSubscription } from "@/lib/billing/enforce";
import { balances } from "@/lib/billing/ledger";
import { newPassword, recordEvent } from "@/lib/billing/subscriptions";
import { prisma } from "@/lib/prisma";

const STATUSES = new Set(["PENDING", "ACTIVE", "GRACE", "SUSPENDED", "TERMINATED"]);

/**
 * GET /api/billing/subscriptions?q=&status=&online=1 — subscribers with who is
 * online now (RADIUS accounting) and data used this month.
 */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 60);
  const status = url.searchParams.get("status");
  const contains = { contains: q, mode: "insensitive" as const };
  const where: Prisma.SubscriptionWhereInput = {
    organizationId: session.organizationId,
    ...(status && STATUSES.has(status) ? { status: status as SubscriptionStatus } : { status: { not: "TERMINATED" } }),
    ...(q ? { OR: [{ username: contains }, { staticIp: { contains: q } }, { customer: { OR: [{ accountRef: contains }, { name: contains }, { phone: contains }] } }] } : {}),
  };
  const [rows, counts] = await Promise.all([
    prisma.subscription.findMany({ where, select: subscriptionSelect, orderBy: [{ customer: { name: "asc" } }], take: 500 }),
    prisma.subscription.groupBy({ by: ["status"], where: { organizationId: session.organizationId }, _count: true }),
  ]);
  const usernames = rows.map((r) => r.username).filter((u): u is string => !!u);
  const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
  const [online, usage, wallet] = await Promise.all([openSessions(usernames), usageSince(usernames, monthStart), balances([...new Set(rows.map((r) => r.customer.id))])]);
  let list = rows.map((r) => {
    const s = r.username ? online.get(r.username) : undefined;
    return { ...r, balanceKobo: wallet.get(r.customer.id) ?? 0, online: s ? { ip: s.ip, nas: s.nas, since: s.since } : null, usageThisMonth: r.username ? usage.get(r.username) ?? { down: 0, up: 0 } : null };
  });
  if (url.searchParams.get("online") === "1") list = list.filter((r) => r.online);
  return NextResponse.json({
    subscriptions: list,
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count])),
    onlineNow: list.filter((r) => r.online).length,
  });
}

/** POST /api/billing/subscriptions — add a subscriber (Customer Support, administrators). The PPPoE password is returned once. */
export async function POST(request: Request) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const parsed = createSubscriptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid subscriber." }, { status: 400 });
  const input = parsed.data;
  const [customer, plan, nas] = await Promise.all([
    prisma.customer.findFirst({ where: { id: input.customerId, organizationId: session.organizationId }, select: { id: true, accountRef: true, name: true } }),
    prisma.billingPlan.findFirst({ where: { id: input.planId, organizationId: session.organizationId, active: true } }),
    input.nasId ? prisma.radiusNas.findFirst({ where: { id: input.nasId, organizationId: session.organizationId } }) : null,
  ]);
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  if (!plan) return NextResponse.json({ error: "Choose an active plan." }, { status: 404 });
  if (input.nasId && !nas) return NextResponse.json({ error: "Router not found." }, { status: 404 });
  if (input.accessType === "STATIC" && !input.nasId) return NextResponse.json({ error: "A static link needs the router it is on (for suspension)." }, { status: 400 });

  const pppoe = input.accessType === "PPPOE";
  const username = pppoe ? (input.username ?? usernameFor(customer.accountRef)) : null;
  if (username && await prisma.subscription.findUnique({ where: { username } })) {
    return NextResponse.json({ error: `The PPPoE user name ${username} is taken. Choose another.` }, { status: 409 });
  }
  if (input.staticIp && await prisma.subscription.findFirst({ where: { organizationId: session.organizationId, staticIp: input.staticIp, status: { not: "TERMINATED" } } })) {
    return NextResponse.json({ error: `${input.staticIp} is already given to another subscriber.` }, { status: 409 });
  }
  const secret = pppoe ? newPassword(input.password) : null;
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.subscription.create({
      data: {
        organizationId: session.organizationId, customerId: customer.id, planId: plan.id, accessType: input.accessType, username, ntHash: secret?.hash ?? null,
        staticIp: input.staticIp ?? null, nasId: input.nasId ?? null, status: input.status, paidUntil: input.paidUntil ?? null,
        graceDays: input.graceDays, neverSuspend: input.neverSuspend, notes: input.notes ?? null,
      },
      select: subscriptionSelect,
    });
    const actor = { organizationId: session.organizationId, id: session.id };
    await recordEvent(tx, actor, row.id, "CREATED", { toStatus: input.status });
    await enqueue(tx, session.organizationId, row.id, actionsFor(null, { accessType: input.accessType, status: input.status, planId: plan.id, staticIp: input.staticIp ?? null }), "New static link not active yet");
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.SUBSCRIPTION_CREATED, entityType: "Subscription", entityId: row.id,
      details: { label: `${customer.accountRef} · ${customer.name}: ${plan.name} (${username ?? input.staticIp}) added`, status: input.status } } });
    return row;
  });
  const router = await runForSubscription(created.id);
  return NextResponse.json({ subscription: created, password: secret?.password ?? null, router }, { status: 201 });
}
