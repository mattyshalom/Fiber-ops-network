import { NextResponse } from "next/server";
import { z } from "zod";
import { customerSession } from "@/lib/billing/portal";
import { portalGuard } from "@/lib/billing/portal-api";
import { customerReply, SupportError } from "@/lib/billing/support";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS } from "@/lib/rate-limit";

type Context = { params: Promise<{ orgId: string; id: string }> };

/** GET /api/my/:orgId/tickets/:id — one request with its conversation. POST { body } — reply. */
export async function GET(request: Request, { params }: Context) {
  const { orgId, id } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalRead);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (!/^\d{1,18}$/.test(id)) return NextResponse.json({ error: "Request not found." }, { status: 404 });
  const t = await prisma.supportTicket.findFirst({ where: { id: BigInt(id), customerId: session.customerId, organizationId: orgId },
    include: { messages: { orderBy: { id: "asc" }, select: { id: true, author: true, body: true, createdAt: true, staff: { select: { displayName: true } } } } } });
  if (!t) return NextResponse.json({ error: "Request not found." }, { status: 404 });
  if (!session.preview) await prisma.supportTicket.update({ where: { id: t.id }, data: { customerLastAt: new Date() } }); // seen
  return NextResponse.json({ id: t.id.toString(), category: t.category, subject: t.subject, status: t.status, createdAt: t.createdAt,
    // Staff are shown by first name only.
    messages: t.messages.map((m) => ({ id: m.id.toString(), author: m.author, body: m.body, createdAt: m.createdAt, by: m.author === "STAFF" ? (m.staff?.displayName.split(/\s+/)[0] ?? "Support") : null })) });
}

const schema = z.object({ body: z.string().trim().min(1).max(4000) });
export async function POST(request: Request, { params }: Context) {
  const { orgId, id } = await params;
  const blocked = await portalGuard(request, orgId, RATE_LIMITS.portalAction);
  if (blocked) return blocked;
  const session = await customerSession(orgId);
  if (!session) return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
  if (session.preview) return NextResponse.json({ error: "This is a staff preview: replying is turned off." }, { status: 403 });
  if (!/^\d{1,18}$/.test(id)) return NextResponse.json({ error: "Request not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Write your reply." }, { status: 400 });
  try { await customerReply(orgId, session.customerId, BigInt(id), parsed.data.body); }
  catch (error) { if (error instanceof SupportError) return NextResponse.json({ error: error.message }, { status: error.status }); throw error; }
  return NextResponse.json({ ok: true });
}
