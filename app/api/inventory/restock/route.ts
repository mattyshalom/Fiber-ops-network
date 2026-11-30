import { InventoryMovementType, Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { canManageInventory } from "@/lib/roles";

/**
 * POST /api/inventory/restock: receive a delivery in one go. Existing items take just a quantity;
 * items not in the catalog yet are created with what arrived. All or nothing; inventory managers.
 * Serialized equipment is received one serial at a time (Record stock action), not here.
 */
const qty = z.string().trim().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{1,3})?$/, "Use a positive amount with up to three decimal places.")
  .refine((v) => Number(v) > 0, "Quantities must be greater than zero.");
const unit = z.string().trim().min(1).max(20).refine((v) => !/^\d/.test(v), "Unit is the unit of measure (m, pcs, roll, box), not the quantity.");
const schema = z.object({
  locationId: z.uuid(),
  notes: z.string().trim().max(500).optional(),
  /** The delivery's supplier and invoice / order number (T11). */
  supplierId: z.uuid().nullable().optional(),
  purchaseRef: z.string().trim().max(80).nullable().optional(),
  lines: z.array(z.object({ itemId: z.uuid(), quantity: qty, lotCode: z.string().trim().max(100).optional(), unitCostKobo: z.number().int().min(0).max(10_000_000_000).nullable().optional() })).max(500).default([]),
  newItems: z.array(z.object({
    sku: z.string().trim().min(1).max(60), name: z.string().trim().min(2).max(160), category: z.string().trim().min(1).max(80),
    unit, quantity: qty, reorderLevel: z.string().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{1,3})?$/).optional(),
    unitCostKobo: z.number().int().min(0).max(10_000_000_000).nullable().optional(),
  })).max(50).default([]),
}).refine((v) => v.lines.length + v.newItems.length > 0, "Enter at least one quantity received.")
  .refine((v) => new Set(v.lines.map((l) => l.itemId)).size === v.lines.length, "Each item can appear once.")
  .refine((v) => new Set(v.newItems.map((n) => n.sku.toLowerCase())).size === v.newItems.length, "Two new items have the same SKU.");

class Refused extends Error { constructor(message: string, public status = 400) { super(message); } }

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canManageInventory(session.role)) return NextResponse.json({ error: "Only inventory managers can receive stock." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues.find((i) => i.code === "custom")?.message ?? parsed.error.issues[0]?.message ?? "Check the quantities." }, { status: 400 });
  const { locationId, notes, lines, newItems, purchaseRef } = parsed.data;
  const org = session.organizationId;
  const note = notes ? `Restock: ${notes}` : "Restock";

  try {
    const result = await prisma.$transaction(async (tx) => {
      const location = await tx.inventoryLocation.findFirst({ where: { id: locationId, organizationId: org, isActive: true }, select: { id: true, code: true } });
      if (!location) throw new Refused("Choose an active stock location.", 404);
      const supplierId = parsed.data.supplierId ? (await tx.inventorySupplier.findFirst({ where: { id: parsed.data.supplierId, organizationId: org }, select: { id: true } }))?.id ?? null : null;
      if (parsed.data.supplierId && !supplierId) throw new Refused("Supplier not found.", 404);
      const items = await tx.inventoryItem.findMany({ where: { organizationId: org, id: { in: lines.map((l) => l.itemId) } }, select: { id: true, sku: true, name: true, unit: true, serialized: true, trackLot: true, isActive: true } });
      const byId = new Map(items.map((i) => [i.id, i]));
      for (const l of lines) {
        const item = byId.get(l.itemId);
        if (!item || !item.isActive) throw new Refused("An item in the list is archived or no longer exists. Refresh and try again.", 404);
        if (item.serialized) throw new Refused(`${item.name} is serialized: receive each unit with its serial number in Record stock action.`);
        if (item.trackLot && !l.lotCode) throw new Refused(`${item.name} is lot-tracked: enter its lot / batch code.`);
      }
      if (newItems.length) {
        const taken = await tx.inventoryItem.findMany({ where: { organizationId: org, sku: { in: newItems.map((n) => n.sku), mode: "insensitive" } }, select: { sku: true, name: true } });
        if (taken.length) throw new Refused(`SKU ${taken[0].sku} is already used by ${taken[0].name}: enter its quantity in the list instead of adding it again.`, 409);
      }

      const receive = async (item: { id: string; sku: string; name: string }, quantityText: string, lotCode: string | null, unitCostKobo: number | null = null) => {
        const quantity = new Prisma.Decimal(quantityText);
        await tx.inventoryBalance.upsert({
          where: { itemId_locationId: { itemId: item.id, locationId } },
          create: { organizationId: org, itemId: item.id, locationId, quantity },
          update: { quantity: { increment: quantity }, version: { increment: 1 } },
        });
        const movement = await tx.inventoryMovement.create({
          data: { organizationId: org, itemId: item.id, type: InventoryMovementType.RECEIPT, quantity, toLocationId: locationId, lotCode, actorId: session.id, notes: note,
            supplierId, purchaseRef: purchaseRef || null, unitCostKobo },
          select: { id: true },
        });
        // The last purchase price becomes the item's unit cost (stock value), and the supplier its usual one.
        if (unitCostKobo !== null || supplierId) await tx.inventoryItem.update({ where: { id: item.id }, data: { ...(unitCostKobo !== null ? { unitCostKobo } : {}), ...(supplierId ? { supplierId } : {}) } });
        await tx.auditEvent.create({ data: { organizationId: org, actorId: session.id, action: "INVENTORY_RECEIPT", entityType: "InventoryMovement", entityId: movement.id,
          details: { label: `${item.sku} · ${item.name}: +${quantity.toString()} at ${location.code}`, searchText: `${item.sku} ${item.name} restock receipt`, changes: { quantity: quantity.toString(), toLocationId: locationId } } } });
      };

      for (const l of lines) {
        const item = byId.get(l.itemId)!;
        await receive(item, l.quantity, item.trackLot ? l.lotCode ?? null : null, l.unitCostKobo ?? null);
      }
      for (const n of newItems) {
        const created = await tx.inventoryItem.create({
          data: { organizationId: org, sku: n.sku, name: n.name, category: n.category, unit: n.unit, reorderLevel: new Prisma.Decimal(n.reorderLevel ?? "0") },
          select: { id: true, sku: true, name: true },
        });
        await tx.auditEvent.create({ data: { organizationId: org, actorId: session.id, action: "INVENTORY_ITEM_CREATED", entityType: "InventoryItem", entityId: created.id,
          details: { label: `${created.sku} · ${created.name}`, searchText: `${created.sku} ${created.name} inventory item created (restock)` } } });
        await receive(created, n.quantity, null, n.unitCostKobo ?? null);
      }
      return { received: lines.length, created: newItems.length, location: location.code };
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof Refused) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return NextResponse.json({ error: "A new item's SKU is already in use. Refresh and enter its quantity in the list." }, { status: 409 });
    throw error;
  }
}
