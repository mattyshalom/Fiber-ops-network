import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { canFieldMap, forbiddenAdmin, isAdminRole, requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";

const updateSchema = z.object({
  accountRef: z.string().trim().min(1).max(60).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  address: z.string().trim().max(300).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
}).refine((value) => Object.values(value).some((field) => field !== undefined), "Provide at least one customer field to update.")
  .refine((value) => (value.latitude === undefined) === (value.longitude === undefined) && (value.latitude === null) === (value.longitude === null), "Provide both latitude and longitude, or clear both.");

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!isAdminRole(session.role)) {
    // Field mapping engineers may set or correct where a customer is (both coordinates), nothing else.
    const onlyLocation = parsed.success && parsed.data.latitude != null && parsed.data.longitude != null
      && Object.entries(parsed.data).every(([key, value]) => key === "latitude" || key === "longitude" || value === undefined);
    if (!canFieldMap(session.role, session.fieldMapper) || !onlyLocation) return forbiddenAdmin();
  }
  if (!parsed.success) return NextResponse.json({ error: "Customer details are invalid.", issues: parsed.error.issues }, { status: 400 });

  try {
    const customer = await prisma.$transaction(async (tx) => {
      const existing = await tx.customer.findFirst({
        where: { id, organizationId: session.organizationId },
        select: { accountRef: true, name: true, phone: true, address: true, latitude: true, longitude: true },
      });
      if (!existing) return null;
      const updated = await tx.customer.updateMany({
        where: { id, organizationId: session.organizationId },
        data: parsed.data,
      });
      if (!updated.count) return null;
      const changes: Record<string, { from: string | number | null; to: string | number | null }> = {};
      for (const field of ["accountRef", "name", "phone", "address", "latitude", "longitude"] as const) {
        const nextValue = parsed.data[field] === undefined ? existing[field] : parsed.data[field];
        if (nextValue !== existing[field]) changes[field] = { from: existing[field], to: nextValue };
      }
      const nextAccountRef = parsed.data.accountRef ?? existing.accountRef;
      const nextName = parsed.data.name ?? existing.name;
      const label = `${nextAccountRef} · ${nextName}`;
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "CUSTOMER_UPDATED",
          entityType: "Customer",
          entityId: id,
          details: { label, searchText: `${label} ${JSON.stringify(changes)}`, changes },
        },
      });
      return tx.customer.findFirst({ where: { id, organizationId: session.organizationId } });
    });
    if (!customer) return NextResponse.json({ error: "Customer not found." }, { status: 404 });
    return NextResponse.json(customer);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "That account reference already exists." }, { status: 409 });
    }
    throw error;
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!isAdminRole(session.role)) return forbiddenAdmin();
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Customer not found." }, { status: 404 });

  let result: "NOT_FOUND" | "LINKED" | "CONFLICT" | "DELETED";
  try {
    result = await prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id, organizationId: session.organizationId },
        include: { _count: { select: { ports: true, fiberEndpoints: true, incidentLinks: true } } },
      });
      if (!customer) return "NOT_FOUND" as const;
      if (customer._count.ports > 0 || customer._count.fiberEndpoints > 0 || customer._count.incidentLinks > 0) return "LINKED" as const;
      const deleted = await tx.customer.deleteMany({ where: { id, organizationId: session.organizationId } });
      if (!deleted.count) return "CONFLICT" as const;
      await tx.auditEvent.create({
        data: {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "CUSTOMER_DELETED",
          entityType: "Customer",
          entityId: id,
          details: {
            label: `${customer.accountRef} · ${customer.name}`,
            searchText: `${customer.accountRef} ${customer.name}`,
            accountRef: customer.accountRef,
            name: customer.name,
          },
        },
      });
      return "DELETED" as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2003" || error.code === "P2034")) {
      return NextResponse.json({ error: "The customer gained a linked record while deletion was in progress. Reload and remove its assignments before trying again." }, { status: 409 });
    }
    throw error;
  }

  if (result === "NOT_FOUND") return NextResponse.json({ error: "Customer not found." }, { status: 404 });
  if (result === "LINKED") return NextResponse.json({ error: "This customer is assigned to network records or incident history. Remove those links before deleting the customer." }, { status: 409 });
  if (result === "CONFLICT") return NextResponse.json({ error: "Customer changed while deletion was in progress. Reload and try again." }, { status: 409 });
  return NextResponse.json({ id, deleted: true });
}
