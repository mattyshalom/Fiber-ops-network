import { NextResponse } from "next/server";
import { requireSession } from "@/lib/api";
import { stockLevels } from "@/lib/inventory-stock";
import { prisma } from "@/lib/prisma";
import { canViewInventory } from "@/lib/roles";
import { workbook, xlsxResponse } from "@/lib/xlsx/writer";

const money = (kobo: number | null) => (kobo === null ? null : { money: kobo / 100 });

/**
 * GET /api/inventory/export — the inventory as an Excel workbook (T11): stock and value per item,
 * stock per location, serials with supplier and warranty, movements of the last 12 months, suppliers.
 */
export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewInventory(session.role)) return NextResponse.json({ error: "Your role cannot access inventory." }, { status: 403 });
  const org = session.organizationId;
  const since = new Date(); since.setFullYear(since.getFullYear() - 1);
  const [lines, balances, serials, movements, suppliers] = await Promise.all([
    stockLevels(org),
    prisma.inventoryBalance.findMany({ where: { organizationId: org, quantity: { not: 0 } }, include: { item: { select: { sku: true, name: true, unit: true } }, location: { select: { code: true, name: true, type: true, assignedUser: { select: { displayName: true } } } } }, orderBy: [{ location: { name: "asc" } }, { item: { name: "asc" } }] }),
    prisma.inventorySerialBalance.findMany({ where: { organizationId: org }, include: { item: { select: { sku: true, name: true } }, location: { select: { name: true } }, supplier: { select: { name: true } } }, orderBy: [{ item: { name: "asc" } }, { serialNumber: "asc" }], take: 50_000 }),
    prisma.inventoryMovement.findMany({ where: { organizationId: org, createdAt: { gte: since } }, include: { item: { select: { sku: true, name: true, unit: true } }, fromLocation: { select: { name: true } }, toLocation: { select: { name: true } }, supplier: { select: { name: true } }, actor: { select: { displayName: true } } }, orderBy: { createdAt: "desc" }, take: 50_000 }),
    prisma.inventorySupplier.findMany({ where: { organizationId: org }, orderBy: { name: "asc" } }),
  ]);
  const now = new Date();
  const file = workbook([
    { name: "Stock", columns: [{ header: "SKU", width: 16 }, { header: "Item", width: 32 }, { header: "Category", width: 16 }, { header: "Unit" }, { header: "On hand" }, { header: "Available" }, { header: "Reorder level" }, { header: "Low", width: 8 }, { header: "Unit cost (NGN)", width: 16 }, { header: "Value (NGN)", width: 16 }, { header: "Supplier", width: 24 }],
      rows: lines.map((l) => [l.sku, l.name, l.category, l.unit, l.onHand, l.available, l.reorderLevel, l.low ? "LOW" : "", money(l.unitCostKobo), money(l.valueKobo), l.supplier]) },
    { name: "By location", columns: [{ header: "Location", width: 24 }, { header: "Type", width: 14 }, { header: "Held by", width: 20 }, { header: "SKU", width: 16 }, { header: "Item", width: 32 }, { header: "Quantity" }, { header: "Reserved" }, { header: "Unit" }],
      rows: balances.map((b) => [b.location.name, b.location.type.replace("_", " ").toLowerCase(), b.location.assignedUser?.displayName ?? null, b.item.sku, b.item.name, b.quantity.toNumber(), b.reservedQuantity.toNumber(), b.item.unit]) },
    { name: "Serials and warranty", columns: [{ header: "Serial", width: 22 }, { header: "SKU", width: 16 }, { header: "Item", width: 28 }, { header: "Where", width: 22 }, { header: "Supplier", width: 22 }, { header: "Purchased", width: 18 }, { header: "Cost (NGN)", width: 14 }, { header: "Warranty until", width: 18 }, { header: "Under warranty", width: 14 }],
      rows: serials.map((s) => [s.serialNumber, s.item.sku, s.item.name, s.location?.name ?? "Issued (in use)", s.supplier?.name ?? null, s.purchasedAt, money(s.unitCostKobo), s.warrantyUntil, s.warrantyUntil ? (s.warrantyUntil > now ? "yes" : "expired") : null]) },
    { name: "Movements (12 months)", columns: [{ header: "When", width: 18 }, { header: "Type", width: 12 }, { header: "SKU", width: 16 }, { header: "Item", width: 28 }, { header: "Quantity" }, { header: "Unit" }, { header: "From", width: 20 }, { header: "To", width: 20 }, { header: "Serial", width: 20 }, { header: "Supplier", width: 20 }, { header: "Invoice / order", width: 18 }, { header: "Unit cost (NGN)", width: 16 }, { header: "By", width: 18 }, { header: "Notes", width: 30 }],
      rows: movements.map((m) => [m.createdAt, m.type.toLowerCase(), m.item.sku, m.item.name, m.quantity.toNumber(), m.item.unit, m.fromLocation?.name ?? null, m.toLocation?.name ?? null, m.serialNumber, m.supplier?.name ?? null, m.purchaseRef, money(m.unitCostKobo), m.actor?.displayName ?? null, m.notes]) },
    { name: "Suppliers", columns: [{ header: "Name", width: 28 }, { header: "Contact", width: 20 }, { header: "Phone", width: 16 }, { header: "E-mail", width: 26 }, { header: "Active", width: 8 }, { header: "Notes", width: 40 }],
      rows: suppliers.map((s) => [s.name, s.contactName, s.phone, s.email, s.isActive ? "yes" : "no", s.notes]) },
  ]);
  return xlsxResponse(file, `inventory-${now.toISOString().slice(0, 10)}.xlsx`);
}
