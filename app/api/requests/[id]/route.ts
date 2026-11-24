import { NextResponse } from "next/server";
import { requireRequests } from "@/lib/billing/requests-api";
import { act, actionSchema, isRequestManager, nearestFats, paymentState, readRequestSettings, RequestError } from "@/lib/billing/requests";
import { prisma } from "@/lib/prisma";

const toId = (raw: string) => (/^\d{1,18}$/.test(raw) ? BigInt(raw) : null);

async function load(organizationId: string, id: bigint, userId: string, manager: boolean) {
  const r = await prisma.serviceRequest.findFirst({
    where: { id, organizationId, ...(manager ? {} : { OR: [{ surveyorId: userId }, { installerId: userId }, { ownerId: userId }] }) },
    include: {
      plan: { select: { id: true, name: true, downloadKbps: true, priceKobo: true } },
      owner: { select: { id: true, displayName: true } }, surveyor: { select: { id: true, displayName: true } }, installer: { select: { id: true, displayName: true } },
      fat: { select: { id: true, code: true, name: true } },
      customer: { select: { id: true, accountRef: true } },
      subscription: { select: { id: true, username: true, status: true, paidUntil: true } },
      events: { orderBy: [{ at: "desc" }, { id: "desc" }], take: 100, include: { actor: { select: { displayName: true } } } },
    },
  });
  if (!r) return null;
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { settings: true } });
  const [fats, staff, plans, routers] = await Promise.all([
    r.latitude != null && r.longitude != null ? nearestFats(organizationId, r.latitude, r.longitude, 6) : Promise.resolve([]),
    manager ? prisma.user.findMany({ where: { organizationId, isActive: true, role: { in: ["ENGINEER", "FIELD_SUPERVISOR", "CUSTOMER_SUPPORT", "ORG_ADMIN"] } }, select: { id: true, displayName: true, role: true }, orderBy: { displayName: "asc" } }) : Promise.resolve([]),
    prisma.billingPlan.findMany({ where: { organizationId, active: true }, select: { id: true, name: true, priceKobo: true }, orderBy: { priceKobo: "asc" } }),
    prisma.radiusNas.findMany({ where: { organizationId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const s = readRequestSettings(org.settings);
  return {
    payment: await paymentState(r),
    paymentSettings: { installFeeKobo: s.installFeeKobo, firstMonthUpfront: s.firstMonthUpfront, payBeforeInstall: s.payBeforeInstall },
    ...r, id: String(r.id), events: r.events.map((e) => ({ ...e, id: String(e.id), requestId: undefined })),
    nearby: fats, coverageMeters: readRequestSettings(org.settings).coverageMeters, staff, plans, routers,
  };
}

/** GET /api/requests/:id — the request, its history, FATs nearby and who can be assigned. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireRequests();
  if (!session) return response;
  const id = toId((await context.params).id);
  const data = id === null ? null : await load(session.organizationId, id, session.id, isRequestManager(session.role));
  if (!data) return NextResponse.json({ error: "Request not found." }, { status: 404 });
  return NextResponse.json({ ...data, manager: isRequestManager(session.role), me: session.id });
}

/** POST /api/requests/:id — assign, survey, hold a port, create the login, installed, lost, reopen, note, edit. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireRequests();
  if (!session) return response;
  const id = toId((await context.params).id);
  if (id === null) return NextResponse.json({ error: "Request not found." }, { status: 404 });
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid action." }, { status: 400 });
  try {
    const result = await act({ id: session.id, organizationId: session.organizationId, role: session.role }, id, parsed.data);
    const data = await load(session.organizationId, id, session.id, isRequestManager(session.role));
    return NextResponse.json({ ...data, manager: isRequestManager(session.role), me: session.id, ...result }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof RequestError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
