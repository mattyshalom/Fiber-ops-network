import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { canManageInventory, canViewInventory } from "@/lib/roles";

/**
 * Suppliers (docs/p13-operations-platform-plan.md T11).
 *   GET                      everyone who sees inventory
 *   POST { name, ... }       inventory managers add one
 *   PATCH { id, ... }        inventory managers correct or archive one
 */
const fields = {
  name: z.string().trim().min(2).max(120),
  contactName: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email("Enter a valid e-mail address.").max(160).nullable().optional().or(z.literal("").transform(() => null)),
  notes: z.string().trim().max(2000).nullable().optional(),
};
const createSchema = z.object(fields).strict();
const updateSchema = z.object({ id: z.uuid(), ...fields, name: fields.name.optional(), isActive: z.boolean().optional() }).strict();

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewInventory(session.role)) return NextResponse.json({ error: "Your role cannot access inventory." }, { status: 403 });
  const suppliers = await prisma.inventorySupplier.findMany({ where: { organizationId: session.organizationId }, orderBy: [{ isActive: "desc" }, { name: "asc" }],
    include: { _count: { select: { items: true, serials: true, movements: true } } } });
  return NextResponse.json(suppliers);
}

async function write(request: Request, mode: "create" | "update") {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageInventory(session.role)) return NextResponse.json({ error: "Only inventory managers manage suppliers." }, { status: 403 });
  const parsed = (mode === "create" ? createSchema : updateSchema).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Check the supplier." }, { status: 400 });
  const data = parsed.data as z.infer<typeof updateSchema>;
  try {
    const row = mode === "create"
      ? await prisma.inventorySupplier.create({ data: { organizationId: session.organizationId, name: data.name!, contactName: data.contactName ?? null, phone: data.phone ?? null, email: data.email ?? null, notes: data.notes ?? null } })
      : await (async () => {
        const found = await prisma.inventorySupplier.findFirst({ where: { id: data.id, organizationId: session.organizationId } });
        if (!found) return null;
        const { id, ...changes } = data;
        return prisma.inventorySupplier.update({ where: { id }, data: changes });
      })();
    if (!row) return NextResponse.json({ error: "Supplier not found." }, { status: 404 });
    await prisma.auditEvent.create({ data: { organizationId: session.organizationId, actorId: session.id, action: mode === "create" ? "INVENTORY_SUPPLIER_CREATED" : "INVENTORY_SUPPLIER_UPDATED", entityType: "InventorySupplier", entityId: row.id, details: { label: row.name } } });
    return NextResponse.json(row, { status: mode === "create" ? 201 : 200 });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return NextResponse.json({ error: "A supplier with that name already exists." }, { status: 409 });
    throw error;
  }
}

export const POST = (request: Request) => write(request, "create");
export const PATCH = (request: Request) => write(request, "update");
