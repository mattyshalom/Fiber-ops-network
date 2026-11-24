import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { announceRequest, createRequest, isRequestManager, requestInputSchema, RequestError, STAGES } from "@/lib/billing/requests";
import { requireRequests } from "@/lib/billing/requests-api";
import { prisma } from "@/lib/prisma";

const listSelect = {
  id: true, source: true, stage: true, stageChangedAt: true, name: true, phone: true, address: true, nearestMeters: true, surveyResult: true, surveyAt: true, installAt: true, createdAt: true, lostReason: true, paymentRequestedAt: true, paidAt: true,
  plan: { select: { name: true } }, owner: { select: { displayName: true } }, surveyor: { select: { id: true, displayName: true } }, installer: { select: { id: true, displayName: true } },
} satisfies Prisma.ServiceRequestSelect;

/** GET /api/requests?stage=&q=&mine=1 — managers see all; engineers only their jobs. */
export async function GET(request: Request) {
  const { session, response } = await requireRequests();
  if (!session) return response;
  const url = new URL(request.url);
  const stage = url.searchParams.get("stage");
  const q = url.searchParams.get("q")?.trim();
  const manager = isRequestManager(session.role);
  const mine = !manager && session.role === "ENGINEER" ? true : url.searchParams.get("mine") === "1";
  const where: Prisma.ServiceRequestWhereInput = {
    organizationId: session.organizationId,
    ...(stage && (STAGES as readonly string[]).includes(stage) ? { stage } : {}),
    ...(mine ? { OR: [{ surveyorId: session.id }, { installerId: session.id }, { ownerId: session.id }] } : {}),
    ...(q ? { AND: [{ OR: [{ name: { contains: q, mode: "insensitive" } }, { phone: { contains: q.replace(/\D/g, "").slice(-8) || q } }, { address: { contains: q, mode: "insensitive" } }, ...(/^\d+$/.test(q) ? [{ id: BigInt(q) }] : [])] }] } : {}),
  };
  const [rows, counts] = await Promise.all([
    prisma.serviceRequest.findMany({ where, select: listSelect, orderBy: [{ stageChangedAt: "desc" }], take: 200 }),
    prisma.serviceRequest.groupBy({ by: ["stage"], where: { organizationId: session.organizationId, ...(mine ? { OR: [{ surveyorId: session.id }, { installerId: session.id }, { ownerId: session.id }] } : {}) }, _count: true }),
  ]);
  return NextResponse.json({
    manager,
    counts: Object.fromEntries(counts.map((c) => [c.stage, c._count])),
    requests: rows.map((r) => ({ ...r, id: String(r.id) })),
  });
}

/** POST /api/requests — staff enter a request (phone call, walk-in). */
export async function POST(request: Request) {
  const { session, response } = await requireRequests(true);
  if (!session) return response;
  const parsed = requestInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  try {
    const r = await createRequest(session.organizationId, parsed.data, { source: "STAFF", actorId: session.id });
    if (r.duplicate) return NextResponse.json({ error: `This phone number already has an open request (#${r.request.id}).`, id: String(r.request.id) }, { status: 409 });
    void announceRequest(session.organizationId, r.request.id).catch(() => undefined);
    return NextResponse.json({ id: String(r.request.id), covered: r.covered }, { status: 201 });
  } catch (e) {
    if (e instanceof RequestError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
