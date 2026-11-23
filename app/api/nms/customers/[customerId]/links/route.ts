import { NextResponse } from "next/server";
import { z } from "zod";
import { AUDIT } from "@/lib/audit-events";
import { requireNms, UUID } from "@/lib/nms/api";
import { hashToken, newToken } from "@/lib/nms/customer-usage";
import { prisma } from "@/lib/prisma";
import { RATE_LIMITS, rateLimited } from "@/lib/rate-limit";

type Context = { params: Promise<{ customerId: string }> };
const schema = z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)]), label: z.string().trim().max(80).optional() }).strict();

async function customerOf(organizationId: string, customerId: string) {
  if (!UUID.test(customerId)) return null;
  return prisma.customer.findFirst({ where: { id: customerId, organizationId }, select: { id: true, accountRef: true, name: true } });
}

/** GET /api/nms/customers/:customerId/links — the customer's share links (tokens are never shown again). */
export async function GET(_request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const customer = await customerOf(session.organizationId, (await params).customerId);
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const links = await prisma.customerUsageLink.findMany({
    where: { organizationId: session.organizationId, customerId: customer.id },
    select: { id: true, label: true, createdAt: true, expiresAt: true, revokedAt: true, lastViewedAt: true, views: true, createdBy: { select: { displayName: true } } },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json(links);
}

/**
 * POST /api/nms/customers/:customerId/links { days: 7|30|90|365, label? } — NOC staff and administrators.
 * Returns the link once; only its hash is stored.
 */
export async function POST(request: Request, { params }: Context) {
  const { session, response } = await requireNms("operate");
  if (!session) return response;
  const customer = await customerOf(session.organizationId, (await params).customerId);
  if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose how long the link lasts: 7, 30, 90 or 365 days." }, { status: 400 });
  const limited = rateLimited(RATE_LIMITS.usageLinkCreate, session.id, "Too many links created. Try again in a few minutes.");
  if (limited) return limited;
  const token = newToken();
  const expiresAt = new Date(Date.now() + parsed.data.days * 86_400_000);
  const link = await prisma.$transaction(async (tx) => {
    const row = await tx.customerUsageLink.create({ data: { organizationId: session.organizationId, customerId: customer.id, tokenHash: hashToken(token), label: parsed.data.label || null, createdById: session.id, expiresAt } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: AUDIT.CUSTOMER_USAGE_LINK_CREATED, entityType: "Customer", entityId: customer.id, details: { label: `Usage link for ${customer.accountRef} · ${customer.name}`, linkId: row.id, expiresAt: expiresAt.toISOString() } } });
    return row;
  });
  const origin = (process.env.APP_URL?.trim() || new URL(request.url).origin).replace(/\/$/, "");
  return NextResponse.json({ id: link.id, url: `${origin}/usage/${token}`, expiresAt }, { status: 201 });
}
