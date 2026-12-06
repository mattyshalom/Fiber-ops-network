import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canEditTopology, canFieldMap, forbidden, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const customerSchema = z.object({
  accountRef: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
}).refine((value) => (value.latitude == null) === (value.longitude == null), "Provide both latitude and longitude.");

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const customers = await prisma.customer.findMany({
    where: { organizationId: session.organizationId },
    include: { ports: { select: { number: true, fat: { select: { id: true, code: true, name: true } } } } },
    orderBy: { name: "asc" },
    take: 1000,
  });
  return NextResponse.json(customers);
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canEditTopology(session.role) && !canFieldMap(session.role, session.fieldMapper)) return forbidden();
  const parsed = customerSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Account reference and name are required." }, { status: 400 });
  try {
    const customer = await prisma.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: {
          organizationId: session.organizationId,
          accountRef: parsed.data.accountRef,
          name: parsed.data.name,
          phone: parsed.data.phone || null,
          address: parsed.data.address || null,
          latitude: parsed.data.latitude ?? null,
          longitude: parsed.data.longitude ?? null,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "CUSTOMER_CREATED",
          entityType: "Customer",
          entityId: created.id,
          details: {
            label: `${created.accountRef} · ${created.name}`,
            searchText: `${created.accountRef} ${created.name} ${created.phone ?? ""} ${created.address ?? ""}`,
            accountRef: created.accountRef,
            name: created.name,
          },
        },
      });
      return created;
    });
    return NextResponse.json(customer, { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "That account reference already exists." }, { status: 409 });
    }
    throw error;
  }
}
