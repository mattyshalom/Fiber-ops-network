import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBilling } from "@/lib/billing/api";
import { prisma } from "@/lib/prisma";

/** GET /api/billing/customers?q= — find customers by account, name, phone or PPPoE user name (first 20 without q). */
export async function GET(request: Request) {
  const { session, response } = await requireBilling("view");
  if (!session) return response;
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 60);
  const contains = { contains: q, mode: "insensitive" as const };
  const customers = await prisma.customer.findMany({
    where: { organizationId: session.organizationId, ...(q ? { OR: [{ accountRef: contains }, { name: contains }, { phone: contains }, { subscriptions: { some: { username: contains } } }] } : {}) },
    select: { id: true, accountRef: true, name: true, phone: true, status: true, _count: { select: { subscriptions: { where: { status: { not: "TERMINATED" } } } } } },
    orderBy: { name: "asc" }, take: 20,
  });
  return NextResponse.json(customers.map(({ _count, ...c }) => ({ ...c, services: _count.subscriptions })));
}

const schema = z.object({
  accountRef: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email("Enter a valid e-mail address.").max(160).optional().or(z.literal("")),
  address: z.string().trim().max(300).optional(),
  /** The customer agreed to service messages by WhatsApp. */
  whatsappOptIn: z.boolean().optional(),
});

/** POST /api/billing/customers — sign up a new customer from billing (Customer Support, administrators). */
export async function POST(request: Request) {
  const { session, response } = await requireBilling("operate");
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.path[0] === "email" ? "Enter a valid e-mail address." : "Account number and name are required." }, { status: 400 });
  if (await prisma.customer.findFirst({ where: { organizationId: session.organizationId, accountRef: parsed.data.accountRef } })) return NextResponse.json({ error: "That account number already exists." }, { status: 409 });
  const customer = await prisma.$transaction(async (tx) => {
    const created = await tx.customer.create({ data: { organizationId: session.organizationId, accountRef: parsed.data.accountRef, name: parsed.data.name, phone: parsed.data.phone || null, email: parsed.data.email || null, address: parsed.data.address || null, whatsappOptIn: parsed.data.whatsappOptIn ?? false } });
    await tx.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: "CUSTOMER_CREATED", entityType: "Customer", entityId: created.id,
      details: { label: `${created.accountRef} · ${created.name}`, searchText: `${created.accountRef} ${created.name} ${created.phone ?? ""}`, accountRef: created.accountRef, name: created.name, source: "billing" } } });
    return created;
  });
  return NextResponse.json({ id: customer.id, accountRef: customer.accountRef, name: customer.name, phone: customer.phone, status: customer.status, services: 0 }, { status: 201 });
}
