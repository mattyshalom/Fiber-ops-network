import {
  InventoryLocationType,
  InventoryMovementType,
  InventoryReservationStatus,
  Prisma,
} from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/api";
import { prisma } from "@/lib/prisma";
import { formatInventoryQuantity } from "@/lib/inventory";
import { canManageInventory, canReviewSurveys, canViewIncidentQueue, canViewInventory } from "@/lib/roles";

const quantitySchema = z.string().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{1,3})?$/, "Use a positive amount with up to three decimal places.")
  .refine((value) => Number(value) > 0, "Quantity must be greater than zero.");
const unitSchema = z.string().trim().min(1).max(20)
  .refine((v) => !/^\d/.test(v), "Unit is the unit of measure (m, pcs, roll, box), not the quantity. Record quantities with a Receipt or the opening stock.");
const itemSchema = z.object({
  action: z.literal("CREATE_ITEM"),
  sku: z.string().trim().min(1).max(40),
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(60),
  unit: unitSchema,
  description: z.string().trim().max(2000).optional(),
  serialized: z.boolean().default(false),
  trackLot: z.boolean().default(false),
  reorderLevel: z.string().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{1,3})?$/).default("0"),
  /** T11: unit cost (kobo), warranty from purchase (months), usual supplier. */
  unitCostKobo: z.number().int().min(0).max(10_000_000_000).nullable().optional(),
  warrantyMonths: z.number().int().min(0).max(240).nullable().optional(),
  supplierId: z.uuid().nullable().optional(),
  /** Optional opening stock, received at a location as the item is created (bulk items only). */
  openingQuantity: quantitySchema.optional(),
  openingLocationId: z.uuid().optional(),
  openingLotCode: z.string().trim().max(100).optional(),
}).refine((v) => !v.openingQuantity || !!v.openingLocationId, { message: "Choose where the opening stock is.", path: ["openingLocationId"] });
// Correcting a catalog item after creation (mistakes happen): every field optional, at least one given.
const updateItemSchema = z.object({
  action: z.literal("UPDATE_ITEM"),
  itemId: z.uuid(),
  sku: z.string().trim().min(1).max(40).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  category: z.string().trim().min(2).max(60).optional(),
  unit: unitSchema.optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  serialized: z.boolean().optional(),
  trackLot: z.boolean().optional(),
  reorderLevel: z.string().regex(/^(?:0|[1-9]\d{0,10})(?:\.\d{1,3})?$/).optional(),
  isActive: z.boolean().optional(),
  unitCostKobo: z.number().int().min(0).max(10_000_000_000).nullable().optional(),
  warrantyMonths: z.number().int().min(0).max(240).nullable().optional(),
  supplierId: z.uuid().nullable().optional(),
});
const locationSchema = z.object({
  action: z.literal("CREATE_LOCATION"),
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(120),
  type: z.nativeEnum(InventoryLocationType),
  popAssetId: z.uuid().nullable().optional(),
});
// Correcting a stock location after creation.
const updateLocationSchema = z.object({
  action: z.literal("UPDATE_LOCATION"),
  locationId: z.uuid(),
  code: z.string().trim().min(1).max(32).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  type: z.nativeEnum(InventoryLocationType).optional(),
  popAssetId: z.uuid().nullable().optional(),
  isActive: z.boolean().optional(),
  /** A field store (van, bag) held by a technician: their job materials come from it (T10). */
  assignedUserId: z.uuid().nullable().optional(),
});
const referenceFields = {
  incidentId: z.uuid().nullable().optional(),
  surveyId: z.uuid().nullable().optional(),
  projectId: z.uuid().nullable().optional(),
  lotCode: z.string().trim().max(100).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
};
const movementSchema = z.object({
  action: z.literal("MOVEMENT"),
  itemId: z.uuid(),
  type: z.nativeEnum(InventoryMovementType),
  quantity: quantitySchema,
  fromLocationId: z.uuid().nullable().optional(),
  toLocationId: z.uuid().nullable().optional(),
  serialNumber: z.string().trim().max(120).nullable().optional(),
  /** Receipts (T11): supplier, invoice / order number, cost of one unit in kobo. */
  supplierId: z.uuid().nullable().optional(),
  purchaseRef: z.string().trim().max(80).nullable().optional(),
  unitCostKobo: z.number().int().min(0).max(10_000_000_000).nullable().optional(),
  ...referenceFields,
}).refine((value) => {
  if (value.type === InventoryMovementType.RECEIPT || value.type === InventoryMovementType.RETURN) {
    return Boolean(value.toLocationId) && !value.fromLocationId;
  }
  if (value.type === InventoryMovementType.TRANSFER) {
    return Boolean(value.fromLocationId && value.toLocationId && value.fromLocationId !== value.toLocationId);
  }
  if (value.type === InventoryMovementType.ISSUE) return Boolean(value.fromLocationId) && !value.toLocationId;
  return Boolean(value.fromLocationId) !== Boolean(value.toLocationId);
}, { message: "Choose valid source and destination locations for this movement." });
const reserveSchema = z.object({
  action: z.literal("RESERVE"),
  itemId: z.uuid(),
  locationId: z.uuid(),
  quantity: quantitySchema,
  serialNumber: z.string().trim().max(120).nullable().optional(),
  ...referenceFields,
});
const reservationActionSchema = z.object({
  action: z.literal("RESERVATION_ACTION"),
  reservationId: z.uuid(),
  operation: z.enum(["RELEASE", "ISSUE"]),
});
const postSchema = z.discriminatedUnion("action", [
  itemSchema,
  updateItemSchema,
  locationSchema,
  updateLocationSchema,
  movementSchema,
  reserveSchema,
  reservationActionSchema,
]);

async function createAudit(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; actorId: string; action: string; entityType: string; entityId: string; label: string; changes?: Prisma.InputJsonValue },
) {
  await tx.auditEvent.create({
    data: {
      organizationId: input.organizationId,
      actorId: input.actorId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      details: {
        label: input.label,
        searchText: `${input.label} ${input.action.replaceAll("_", " ").toLowerCase()}`,
        ...(input.changes ? { changes: input.changes } : {}),
      },
    },
  });
}

async function ensureBalance(tx: Prisma.TransactionClient, organizationId: string, itemId: string, locationId: string) {
  await tx.inventoryBalance.upsert({
    where: { itemId_locationId: { itemId, locationId } },
    create: { organizationId, itemId, locationId },
    update: {},
  });
  const balance = await tx.inventoryBalance.findUnique({
    where: { itemId_locationId: { itemId, locationId } },
  });
  if (!balance) throw new Error("Inventory balance could not be loaded.");
  return balance;
}

async function updateBalance(
  tx: Prisma.TransactionClient,
  balance: Awaited<ReturnType<typeof ensureBalance>>,
  change: { quantity?: Prisma.Decimal; reservedQuantity?: Prisma.Decimal; subtract?: boolean },
) {
  const updated = await tx.inventoryBalance.updateMany({
    where: { itemId: balance.itemId, locationId: balance.locationId, version: balance.version },
    data: {
      ...(change.quantity ? { quantity: change.subtract ? { decrement: change.quantity } : { increment: change.quantity } } : {}),
      ...(change.reservedQuantity ? { reservedQuantity: change.subtract ? { decrement: change.reservedQuantity } : { increment: change.reservedQuantity } } : {}),
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) throw new Error("INVENTORY_CONFLICT");
}

async function validateReferences(
  tx: Prisma.TransactionClient,
  organizationId: string,
  actorId: string,
  role: string,
  refs: { incidentId?: string | null; surveyId?: string | null; projectId?: string | null },
) {
  if (refs.incidentId) {
    const incident = await tx.incident.findFirst({
      where: {
        id: refs.incidentId,
        organizationId,
        ...(role === "ENGINEER" ? { assignedToId: actorId } : {}),
        ...(role === "NOC_ENGINEER" ? { currentTeam: "NOC" } : {}),
      },
      select: { id: true },
    });
    if (!incident) return "INCIDENT_NOT_FOUND";
  }
  if (refs.surveyId) {
    const survey = await tx.assetSurvey.findFirst({
      where: {
        id: refs.surveyId,
        organizationId,
        ...(role === "ENGINEER" ? { assignedToId: actorId } : {}),
        ...(!canReviewSurveys(role) && role !== "ENGINEER" ? { createdById: actorId } : {}),
      },
      select: { id: true },
    });
    if (!survey) return "SURVEY_NOT_FOUND";
  }
  if (refs.projectId) {
    const project = await tx.project.findFirst({ where: { id: refs.projectId, organizationId }, select: { id: true } });
    if (!project) return "PROJECT_NOT_FOUND";
  }
  return null;
}

export async function GET() {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewInventory(session.role)) return NextResponse.json({ error: "Your role cannot access inventory." }, { status: 403 });

  const incidentWhere: Prisma.IncidentWhereInput = {
    organizationId: session.organizationId,
    status: { not: "CLOSED" },
  };
  if (session.role === "NOC_ENGINEER") incidentWhere.currentTeam = "NOC";
  if (session.role === "ENGINEER") incidentWhere.assignedToId = session.id;
  const surveyWhere: Prisma.AssetSurveyWhereInput = { organizationId: session.organizationId };
  if (session.role === "ENGINEER") surveyWhere.assignedToId = session.id;
  else if (!canReviewSurveys(session.role)) surveyWhere.createdById = session.id;

  const [items, locations, movements, reservations, projects, incidents, surveys, pops] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { organizationId: session.organizationId },
      include: { balances: { include: { location: { select: { id: true, code: true, name: true } } } }, supplier: { select: { id: true, name: true } } },
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    }),
    prisma.inventoryLocation.findMany({
      where: { organizationId: session.organizationId },
      include: { popAsset: { select: { id: true, code: true, name: true } }, assignedUser: { select: { id: true, displayName: true } } },
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
    }),
    prisma.inventoryMovement.findMany({
      where: { organizationId: session.organizationId },
      include: {
        item: { select: { sku: true, name: true, unit: true } },
        fromLocation: { select: { code: true, name: true } },
        toLocation: { select: { code: true, name: true } },
        actor: { select: { displayName: true } },
        incident: { select: { title: true } },
        survey: { select: { title: true } },
        project: { select: { code: true, name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100,
    }),
    prisma.inventoryReservation.findMany({
      where: {
        organizationId: session.organizationId,
        status: InventoryReservationStatus.OPEN,
        ...(session.role === "ENGINEER" ? { reservedById: session.id } : {}),
      },
      include: {
        item: { select: { sku: true, name: true, unit: true } },
        location: { select: { code: true, name: true } },
        reservedBy: { select: { displayName: true } },
        incident: { select: { title: true } },
        survey: { select: { title: true } },
        project: { select: { code: true, name: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100,
    }),
    prisma.project.findMany({
      where: { organizationId: session.organizationId, status: "ACTIVE" },
      select: { id: true, code: true, name: true },
      orderBy: { name: "asc" },
    }),
    canViewIncidentQueue(session.role) ? prisma.incident.findMany({
      where: incidentWhere,
      select: { id: true, title: true, status: true, asset: { select: { code: true } }, device: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }) : Promise.resolve([]),
    prisma.assetSurvey.findMany({
      where: surveyWhere,
      select: { id: true, title: true, status: true, asset: { select: { code: true } } },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.asset.findMany({
      where: { organizationId: session.organizationId, type: "POP" },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
  ]);

  return NextResponse.json({
    canManage: canManageInventory(session.role),
    canIssue: canManageInventory(session.role) || session.role === "ENGINEER",
    items: items.map(({ balances, ...item }) => ({
      ...item,
      reorderLevel: formatInventoryQuantity(item.reorderLevel),
      balances: balances.map((balance) => ({
        ...balance,
        quantity: formatInventoryQuantity(balance.quantity),
        reservedQuantity: formatInventoryQuantity(balance.reservedQuantity),
        availableQuantity: formatInventoryQuantity(balance.quantity.minus(balance.reservedQuantity)),
      })),
    })),
    locations,
    movements: movements.map((movement) => ({ ...movement, quantity: formatInventoryQuantity(movement.quantity) })),
    reservations: reservations.map((reservation) => ({ ...reservation, quantity: formatInventoryQuantity(reservation.quantity) })),
    projects,
    incidents,
    surveys,
    pops,
    suppliers: await prisma.inventorySupplier.findMany({ where: { organizationId: session.organizationId }, orderBy: [{ isActive: "desc" }, { name: "asc" }] }),
    // Who can hold a van or bag (T10).
    holders: canManageInventory(session.role) ? await prisma.user.findMany({ where: { organizationId: session.organizationId, isActive: true, role: { in: ["ENGINEER", "FIELD_SUPERVISOR", "NOC_ENGINEER"] } }, select: { id: true, displayName: true }, orderBy: { displayName: "asc" } }) : [],
  });
}

export async function POST(request: Request) {
  const { session, response } = await requireSession();
  if (response || !session) return response;
  if (!canViewInventory(session.role)) return NextResponse.json({ error: "Your role cannot access inventory." }, { status: 403 });
  const parsed = postSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues.find((i) => i.code === "custom")?.message ?? "Inventory request is invalid.", issues: parsed.error.issues }, { status: 400 });
  }
  const input = parsed.data;
  const manager = canManageInventory(session.role);
  if ((input.action === "CREATE_ITEM" || input.action === "UPDATE_ITEM" || input.action === "CREATE_LOCATION" || input.action === "UPDATE_LOCATION") && !manager) {
    return NextResponse.json({ error: "Only inventory managers can create or change catalog items and locations." }, { status: 403 });
  }
  if (input.action === "MOVEMENT" && (input.type === InventoryMovementType.RECEIPT || input.type === InventoryMovementType.TRANSFER || input.type === InventoryMovementType.ADJUSTMENT) && !manager) {
    return NextResponse.json({ error: "Only inventory managers can receive, transfer, or adjust stock." }, { status: 403 });
  }
  if ((input.action === "RESERVE" || (input.action === "RESERVATION_ACTION" && input.operation === "ISSUE")) && !manager && session.role !== "ENGINEER") {
    return NextResponse.json({ error: "Your role cannot reserve or issue inventory." }, { status: 403 });
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      if (input.action === "CREATE_ITEM") {
        // Check the opening stock before anything is written: a refused request leaves nothing behind.
        let openingStore: { id: string } | null = null;
        if (input.openingQuantity) {
          if (input.serialized) return { kind: "OPENING_SERIALIZED" as const };
          if (input.trackLot && !input.openingLotCode) return { kind: "LOT_REQUIRED" as const };
          openingStore = await tx.inventoryLocation.findFirst({ where: { id: input.openingLocationId, organizationId: session.organizationId, isActive: true }, select: { id: true } });
          if (!openingStore) return { kind: "LOCATION_NOT_FOUND" as const };
        }
        const created = await tx.inventoryItem.create({
          data: {
            organizationId: session.organizationId,
            sku: input.sku,
            name: input.name,
            category: input.category,
            unit: input.unit,
            description: input.description || null,
            serialized: input.serialized,
            trackLot: input.trackLot,
            reorderLevel: new Prisma.Decimal(input.reorderLevel),
            unitCostKobo: input.unitCostKobo ?? null,
            warrantyMonths: input.warrantyMonths ?? null,
            supplierId: input.supplierId && await tx.inventorySupplier.findFirst({ where: { id: input.supplierId, organizationId: session.organizationId }, select: { id: true } }) ? input.supplierId : null,
          },
          select: { id: true, sku: true, name: true },
        });
        if (input.openingQuantity && openingStore) {
          const store = openingStore;
          const quantity = new Prisma.Decimal(input.openingQuantity);
          await updateBalance(tx, await ensureBalance(tx, session.organizationId, created.id, store.id), { quantity });
          const receipt = await tx.inventoryMovement.create({
            data: { organizationId: session.organizationId, itemId: created.id, type: InventoryMovementType.RECEIPT, quantity, toLocationId: store.id,
              lotCode: input.trackLot ? input.openingLotCode ?? null : null, actorId: session.id, notes: "Opening stock" },
            select: { id: true },
          });
          await createAudit(tx, {
            organizationId: session.organizationId, actorId: session.id, action: "INVENTORY_RECEIPT", entityType: "InventoryMovement", entityId: receipt.id,
            label: `${created.sku} · ${created.name} opening stock`, changes: { quantity: quantity.toString(), toLocationId: store.id },
          });
        }
        await createAudit(tx, {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "INVENTORY_ITEM_CREATED",
          entityType: "InventoryItem",
          entityId: created.id,
          label: `${created.sku} · ${created.name}`,
        });
        return { kind: "CREATED" as const, record: created };
      }

      if (input.action === "UPDATE_ITEM") {
        const item = await tx.inventoryItem.findFirst({ where: { id: input.itemId, organizationId: session.organizationId } });
        if (!item) return { kind: "ITEM_MISSING" as const };
        const next = {
          sku: input.sku ?? item.sku, name: input.name ?? item.name, category: input.category ?? item.category, unit: input.unit ?? item.unit,
          description: input.description === undefined ? item.description : input.description || null,
          serialized: input.serialized ?? item.serialized, trackLot: input.trackLot ?? item.trackLot,
          reorderLevel: input.reorderLevel === undefined ? item.reorderLevel : new Prisma.Decimal(input.reorderLevel),
          isActive: input.isActive ?? item.isActive,
          unitCostKobo: input.unitCostKobo === undefined ? item.unitCostKobo : input.unitCostKobo,
          warrantyMonths: input.warrantyMonths === undefined ? item.warrantyMonths : input.warrantyMonths,
          supplierId: input.supplierId === undefined ? item.supplierId : input.supplierId,
        };
        if (next.supplierId && next.supplierId !== item.supplierId && !await tx.inventorySupplier.findFirst({ where: { id: next.supplierId, organizationId: session.organizationId }, select: { id: true } })) return { kind: "SUPPLIER_NOT_FOUND" as const };
        // How it is tracked cannot change once stock has moved: serial and lot records would no longer match.
        if ((next.serialized !== item.serialized || next.trackLot !== item.trackLot) && await tx.inventoryMovement.count({ where: { itemId: item.id } })) {
          return { kind: "TRACKING_LOCKED" as const };
        }
        if (next.sku !== item.sku && await tx.inventoryItem.findFirst({ where: { organizationId: session.organizationId, sku: next.sku, id: { not: item.id } }, select: { id: true } })) {
          return { kind: "SKU_TAKEN" as const };
        }
        // Archiving must not hide stock: nothing on hand or reserved, no open reservation.
        if (!next.isActive && item.isActive) {
          const [held, openReservations] = await Promise.all([
            tx.inventoryBalance.findFirst({ where: { itemId: item.id, OR: [{ quantity: { gt: 0 } }, { reservedQuantity: { gt: 0 } }] }, select: { itemId: true } }),
            tx.inventoryReservation.count({ where: { itemId: item.id, status: InventoryReservationStatus.OPEN } }),
          ]);
          if (held || openReservations) return { kind: "ARCHIVE_BLOCKED" as const };
        }
        const changes: Record<string, { from: string | boolean | null; to: string | boolean | null }> = {};
        for (const key of ["sku", "name", "category", "unit", "description", "serialized", "trackLot", "isActive", "supplierId"] as const) {
          if (next[key] !== item[key]) changes[key] = { from: item[key], to: next[key] };
        }
        for (const key of ["unitCostKobo", "warrantyMonths"] as const) if (next[key] !== item[key]) changes[key] = { from: item[key] === null ? null : String(item[key]), to: next[key] === null ? null : String(next[key]) };
        if (!new Prisma.Decimal(next.reorderLevel).equals(item.reorderLevel)) changes.reorderLevel = { from: item.reorderLevel.toString(), to: next.reorderLevel.toString() };
        if (!Object.keys(changes).length) return { kind: "UPDATED" as const };
        await tx.inventoryItem.update({ where: { id: item.id }, data: next });
        const verb = changes.isActive ? (next.isActive ? "restored" : "archived") : "corrected";
        await createAudit(tx, {
          organizationId: session.organizationId,
          actorId: session.id,
          action: changes.isActive ? (next.isActive ? "INVENTORY_ITEM_RESTORED" : "INVENTORY_ITEM_ARCHIVED") : "INVENTORY_ITEM_UPDATED",
          entityType: "InventoryItem",
          entityId: item.id,
          label: `${next.sku} · ${next.name} ${verb}`,
          changes: changes as Prisma.InputJsonValue,
        });
        return { kind: "UPDATED" as const };
      }

      if (input.action === "UPDATE_LOCATION") {
        const location = await tx.inventoryLocation.findFirst({ where: { id: input.locationId, organizationId: session.organizationId } });
        if (!location) return { kind: "LOCATION_MISSING" as const };
        const type = input.type ?? location.type;
        // A PoP location points at its PoP; other types do not. Changing to a non-PoP type drops the link.
        const popAssetId = type === InventoryLocationType.POP ? (input.popAssetId === undefined ? location.popAssetId : input.popAssetId) : null;
        if (type === InventoryLocationType.POP && !popAssetId) return { kind: "POP_REQUIRED" as const };
        if (type !== InventoryLocationType.POP && input.popAssetId) return { kind: "POP_NOT_ALLOWED" as const };
        if (popAssetId && popAssetId !== location.popAssetId && !(await tx.asset.findFirst({ where: { id: popAssetId, organizationId: session.organizationId, type: "POP" }, select: { id: true } }))) {
          return { kind: "POP_NOT_FOUND" as const };
        }
        const assignedUserId = type === InventoryLocationType.FIELD_STORE ? (input.assignedUserId === undefined ? location.assignedUserId : input.assignedUserId) : null;
        if (assignedUserId && assignedUserId !== location.assignedUserId && !(await tx.user.findFirst({ where: { id: assignedUserId, organizationId: session.organizationId, isActive: true }, select: { id: true } }))) return { kind: "LOCATION_NOT_FOUND" as const };
        const next = { code: input.code ?? location.code, name: input.name ?? location.name, type, popAssetId, isActive: input.isActive ?? location.isActive, assignedUserId };
        if (next.code !== location.code && await tx.inventoryLocation.findFirst({ where: { organizationId: session.organizationId, code: next.code, id: { not: location.id } }, select: { id: true } })) {
          return { kind: "CODE_TAKEN" as const };
        }
        // Archiving must not hide stock: nothing held or reserved there, no open reservation.
        if (!next.isActive && location.isActive) {
          const [held, openReservations] = await Promise.all([
            tx.inventoryBalance.findFirst({ where: { locationId: location.id, OR: [{ quantity: { gt: 0 } }, { reservedQuantity: { gt: 0 } }] }, select: { itemId: true } }),
            tx.inventoryReservation.count({ where: { locationId: location.id, status: InventoryReservationStatus.OPEN } }),
          ]);
          if (held || openReservations) return { kind: "LOCATION_ARCHIVE_BLOCKED" as const };
        }
        const changes: Record<string, { from: string | boolean | null; to: string | boolean | null }> = {};
        for (const key of ["code", "name", "type", "popAssetId", "isActive", "assignedUserId"] as const) {
          if (next[key] !== location[key]) changes[key] = { from: location[key], to: next[key] };
        }
        if (!Object.keys(changes).length) return { kind: "UPDATED" as const };
        await tx.inventoryLocation.update({ where: { id: location.id }, data: next });
        await createAudit(tx, {
          organizationId: session.organizationId,
          actorId: session.id,
          action: changes.isActive ? (next.isActive ? "INVENTORY_LOCATION_RESTORED" : "INVENTORY_LOCATION_ARCHIVED") : "INVENTORY_LOCATION_UPDATED",
          entityType: "InventoryLocation",
          entityId: location.id,
          label: `${next.code} · ${next.name} ${changes.isActive ? (next.isActive ? "restored" : "archived") : "corrected"}`,
          changes: changes as Prisma.InputJsonValue,
        });
        return { kind: "UPDATED" as const };
      }

      if (input.action === "CREATE_LOCATION") {
        if (input.type === InventoryLocationType.POP && !input.popAssetId) return { kind: "POP_REQUIRED" as const };
        if (input.type !== InventoryLocationType.POP && input.popAssetId) return { kind: "POP_NOT_ALLOWED" as const };
        if (input.popAssetId) {
          const pop = await tx.asset.findFirst({
            where: { id: input.popAssetId, organizationId: session.organizationId, type: "POP" },
            select: { id: true },
          });
          if (!pop) return { kind: "POP_NOT_FOUND" as const };
        }
        const created = await tx.inventoryLocation.create({
          data: {
            organizationId: session.organizationId,
            code: input.code,
            name: input.name,
            type: input.type,
            popAssetId: input.popAssetId ?? null,
          },
          select: { id: true, code: true, name: true },
        });
        await createAudit(tx, {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "INVENTORY_LOCATION_CREATED",
          entityType: "InventoryLocation",
          entityId: created.id,
          label: `${created.code} · ${created.name}`,
        });
        return { kind: "CREATED" as const, record: created };
      }

      if (input.action === "RESERVATION_ACTION") {
        const reservation = await tx.inventoryReservation.findFirst({
          where: { id: input.reservationId, organizationId: session.organizationId, status: InventoryReservationStatus.OPEN },
          include: { item: { select: { sku: true, name: true, serialized: true } } },
        });
        if (!reservation) return { kind: "RESERVATION_NOT_FOUND" as const };
        if (!manager && reservation.reservedById !== session.id) return { kind: "FORBIDDEN" as const };
        const balance = await ensureBalance(tx, session.organizationId, reservation.itemId, reservation.locationId);
        if (input.operation === "RELEASE") {
          if (balance.reservedQuantity.lessThan(reservation.quantity)) return { kind: "BALANCE_CONFLICT" as const };
          await updateBalance(tx, balance, { reservedQuantity: reservation.quantity, subtract: true });
          await tx.inventoryReservation.update({
            where: { id: reservation.id },
            data: { status: InventoryReservationStatus.RELEASED, releasedAt: new Date() },
          });
          await createAudit(tx, {
            organizationId: session.organizationId,
            actorId: session.id,
            action: "INVENTORY_RESERVATION_RELEASED",
            entityType: "InventoryReservation",
            entityId: reservation.id,
            label: `${reservation.item.sku} · ${reservation.item.name}`,
            changes: { quantity: reservation.quantity.toString(), status: "RELEASED" },
          });
          return { kind: "UPDATED" as const };
        }
        if (balance.quantity.lessThan(reservation.quantity) || balance.reservedQuantity.lessThan(reservation.quantity)) {
          return { kind: "BALANCE_CONFLICT" as const };
        }
        if (reservation.item.serialized && reservation.serialNumber) {
          const serial = await tx.inventorySerialBalance.findFirst({
            where: {
              organizationId: session.organizationId,
              itemId: reservation.itemId,
              serialNumber: reservation.serialNumber,
              locationId: reservation.locationId,
            },
            select: { id: true },
          });
          if (!serial) return { kind: "SERIAL_NOT_AVAILABLE" as const };
        }
        await updateBalance(tx, balance, { quantity: reservation.quantity, reservedQuantity: reservation.quantity, subtract: true });
        if (reservation.item.serialized && reservation.serialNumber) {
          const serial = await tx.inventorySerialBalance.updateMany({
            where: {
              organizationId: session.organizationId,
              itemId: reservation.itemId,
              serialNumber: reservation.serialNumber,
              locationId: reservation.locationId,
            },
            data: { locationId: null },
          });
          if (serial.count !== 1) throw new Error("INVENTORY_CONFLICT");
        }
        await tx.inventoryMovement.create({
          data: {
            organizationId: session.organizationId,
            itemId: reservation.itemId,
            type: InventoryMovementType.ISSUE,
            quantity: reservation.quantity,
            fromLocationId: reservation.locationId,
            serialNumber: reservation.serialNumber,
            lotCode: reservation.lotCode,
            incidentId: reservation.incidentId,
            surveyId: reservation.surveyId,
            projectId: reservation.projectId,
            actorId: session.id,
            notes: `Issued from reservation ${reservation.id}`,
          },
        });
        await tx.inventoryReservation.update({
          where: { id: reservation.id },
          data: { status: InventoryReservationStatus.ISSUED, releasedAt: new Date() },
        });
        await createAudit(tx, {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "INVENTORY_RESERVATION_ISSUED",
          entityType: "InventoryReservation",
          entityId: reservation.id,
          label: `${reservation.item.sku} · ${reservation.item.name}`,
          changes: { quantity: reservation.quantity.toString(), status: "ISSUED" },
        });
        return { kind: "UPDATED" as const };
      }

      const item = await tx.inventoryItem.findFirst({
        where: { id: input.itemId, organizationId: session.organizationId, isActive: true },
        select: { id: true, sku: true, name: true, serialized: true, trackLot: true, unit: true, unitCostKobo: true, warrantyMonths: true },
      });
      if (!item) return { kind: "ITEM_NOT_FOUND" as const };
      const quantity = new Prisma.Decimal(input.quantity);
      const serialNumber = "serialNumber" in input ? input.serialNumber?.trim() || null : null;
      const lotCode = input.lotCode?.trim() || null;
      if (item.serialized && (!serialNumber || !quantity.equals(1))) {
        return { kind: "SERIAL_REQUIRED" as const };
      }
      if (!item.serialized && serialNumber) return { kind: "SERIAL_NOT_ALLOWED" as const };
      if (item.trackLot && !lotCode) return { kind: "LOT_REQUIRED" as const };
      if (!item.trackLot && lotCode) return { kind: "LOT_NOT_ALLOWED" as const };
      if (item.serialized && input.action === "MOVEMENT" && input.type === InventoryMovementType.ADJUSTMENT) {
        return { kind: "SERIAL_ADJUSTMENT" as const };
      }

      const refs = {
        incidentId: input.incidentId,
        surveyId: input.surveyId,
        projectId: input.projectId,
      };
      const referenceError = await validateReferences(tx, session.organizationId, session.id, session.role, refs);
      if (referenceError) return { kind: referenceError as "INCIDENT_NOT_FOUND" | "SURVEY_NOT_FOUND" | "PROJECT_NOT_FOUND" };

      if (input.action === "RESERVE") {
        const location = await tx.inventoryLocation.findFirst({
          where: { id: input.locationId, organizationId: session.organizationId, isActive: true },
          select: { id: true },
        });
        if (!location) return { kind: "LOCATION_NOT_FOUND" as const };
        if (item.serialized) {
          if (!serialNumber) return { kind: "SERIAL_REQUIRED" as const };
          const serial = await tx.inventorySerialBalance.findFirst({
            where: { organizationId: session.organizationId, itemId: item.id, serialNumber, locationId: location.id },
            select: { id: true },
          });
          if (!serial) return { kind: "SERIAL_NOT_AVAILABLE" as const };
          const existing = await tx.inventoryReservation.findFirst({
            where: { organizationId: session.organizationId, itemId: item.id, serialNumber, status: InventoryReservationStatus.OPEN },
            select: { id: true },
          });
          if (existing) return { kind: "SERIAL_RESERVED" as const };
        }
        const balance = await ensureBalance(tx, session.organizationId, item.id, location.id);
        if (balance.quantity.minus(balance.reservedQuantity).lessThan(quantity)) return { kind: "INSUFFICIENT_STOCK" as const, available: balance.quantity.minus(balance.reservedQuantity).toString(), unit: item.unit };
        await updateBalance(tx, balance, { reservedQuantity: quantity });
        const reservation = await tx.inventoryReservation.create({
          data: {
            organizationId: session.organizationId,
            itemId: item.id,
            locationId: location.id,
            quantity,
            serialNumber,
            lotCode,
            incidentId: refs.incidentId ?? null,
            surveyId: refs.surveyId ?? null,
            projectId: refs.projectId ?? null,
            reservedById: session.id,
          },
          select: { id: true },
        });
        await createAudit(tx, {
          organizationId: session.organizationId,
          actorId: session.id,
          action: "INVENTORY_RESERVED",
          entityType: "InventoryReservation",
          entityId: reservation.id,
          label: `${item.sku} · ${item.name}`,
          changes: { quantity: quantity.toString(), locationId: location.id },
        });
        return { kind: "CREATED" as const, record: reservation };
      }

      const fromLocationId = input.fromLocationId ?? null;
      const toLocationId = input.toLocationId ?? null;
      // Purchase details only belong on receipts (T11).
      const receipt = input.action === "MOVEMENT" && input.type === InventoryMovementType.RECEIPT;
      const supplierOk = receipt && input.supplierId ? await tx.inventorySupplier.findFirst({ where: { id: input.supplierId, organizationId: session.organizationId }, select: { id: true } }) : null;
      if (receipt && input.supplierId && !supplierOk) return { kind: "SUPPLIER_NOT_FOUND" as const };
      const purchase = { supplierId: supplierOk ? input.supplierId! : null, purchaseRef: receipt ? input.purchaseRef?.trim() || null : null, unitCostKobo: receipt ? input.unitCostKobo ?? null : null };
      const locationIds = [fromLocationId, toLocationId].filter((id): id is string => Boolean(id));
      const validLocations = await tx.inventoryLocation.count({
        where: { organizationId: session.organizationId, id: { in: locationIds }, isActive: true },
      });
      if (validLocations !== new Set(locationIds).size) return { kind: "LOCATION_NOT_FOUND" as const };

      let serialRecord: { id: string; locationId: string | null; lotCode: string | null } | null = null;
      if (item.serialized && serialNumber) {
        if (input.type === InventoryMovementType.RECEIPT) {
          const existing = await tx.inventorySerialBalance.findFirst({
            where: { organizationId: session.organizationId, itemId: item.id, serialNumber },
            select: { id: true },
          });
          if (existing) return { kind: "SERIAL_EXISTS" as const };
        } else {
          serialRecord = await tx.inventorySerialBalance.findFirst({
            where: { organizationId: session.organizationId, itemId: item.id, serialNumber },
            select: { id: true, locationId: true, lotCode: true },
          });
          if (serialRecord && item.trackLot && serialRecord.lotCode !== lotCode) return { kind: "LOT_MISMATCH" as const };
          if (input.type === InventoryMovementType.RETURN) {
            if (!serialRecord || serialRecord.locationId !== null) return { kind: "SERIAL_NOT_ISSUED" as const };
          } else if (!serialRecord || serialRecord.locationId !== fromLocationId) {
            return { kind: "SERIAL_NOT_AT_LOCATION" as const };
          }
        }
      }

      if (fromLocationId) {
        const source = await ensureBalance(tx, session.organizationId, item.id, fromLocationId);
        const available = source.quantity.minus(source.reservedQuantity);
        if (available.lessThan(quantity)) return { kind: "INSUFFICIENT_STOCK" as const, available: available.toString(), unit: item.unit };
        await updateBalance(tx, source, { quantity, subtract: true });
      }
      if (toLocationId) {
        const destination = await ensureBalance(tx, session.organizationId, item.id, toLocationId);
        await updateBalance(tx, destination, { quantity });
      }
      if (item.serialized && serialNumber) {
        if (input.type === InventoryMovementType.RECEIPT) {
          const now = new Date();
          await tx.inventorySerialBalance.create({
            data: { organizationId: session.organizationId, itemId: item.id, serialNumber, lotCode, locationId: toLocationId,
              supplierId: purchase.supplierId, purchasedAt: now, unitCostKobo: purchase.unitCostKobo ?? item.unitCostKobo ?? null,
              warrantyUntil: item.warrantyMonths ? new Date(new Date(now).setMonth(now.getMonth() + item.warrantyMonths)) : null },
          });
        } else {
          const updated = await tx.inventorySerialBalance.updateMany({
            where: { id: serialRecord?.id, locationId: input.type === InventoryMovementType.RETURN ? null : fromLocationId },
            data: {
              locationId: input.type === InventoryMovementType.ISSUE ? null : toLocationId,
              ...(input.type === InventoryMovementType.RETURN ? { lotCode } : {}),
            },
          });
          if (updated.count !== 1) throw new Error("INVENTORY_CONFLICT");
        }
      }
      const movement = await tx.inventoryMovement.create({
        data: {
          organizationId: session.organizationId,
          itemId: item.id,
          type: input.type,
          quantity,
          fromLocationId,
          toLocationId,
          serialNumber,
          lotCode,
          incidentId: refs.incidentId ?? null,
          surveyId: refs.surveyId ?? null,
          projectId: refs.projectId ?? null,
          actorId: session.id,
          notes: input.notes?.trim() || null,
          supplierId: purchase.supplierId, purchaseRef: purchase.purchaseRef, unitCostKobo: purchase.unitCostKobo,
        },
        select: { id: true },
      });
      // The last purchase price becomes the item's unit cost (stock value).
      if (purchase.unitCostKobo !== null) await tx.inventoryItem.update({ where: { id: item.id }, data: { unitCostKobo: purchase.unitCostKobo } });
      await createAudit(tx, {
        organizationId: session.organizationId,
        actorId: session.id,
        action: `INVENTORY_${input.type}`,
        entityType: "InventoryMovement",
        entityId: movement.id,
        label: `${item.sku} · ${item.name}`,
        changes: {
          quantity: quantity.toString(),
          fromLocationId,
          toLocationId,
          serialNumber,
          lotCode,
        },
      });
      return { kind: "CREATED" as const, record: movement };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    if (result.kind === "CREATED") return NextResponse.json(result.record, { status: 201 });
    if (result.kind === "UPDATED") return NextResponse.json({ updated: true });
    if (result.kind === "LOCATION_MISSING") return NextResponse.json({ error: "Stock location not found." }, { status: 404 });
    if (result.kind === "CODE_TAKEN") return NextResponse.json({ error: "Another location already uses that code." }, { status: 409 });
    if (result.kind === "LOCATION_ARCHIVE_BLOCKED") return NextResponse.json({ error: "This location still holds or has reserved stock. Transfer or issue it out (and release its reservations) before archiving." }, { status: 409 });
    if (result.kind === "ITEM_MISSING") return NextResponse.json({ error: "Inventory item not found." }, { status: 404 });
    if (result.kind === "SUPPLIER_NOT_FOUND") return NextResponse.json({ error: "Supplier not found." }, { status: 404 });
    if (result.kind === "TRACKING_LOCKED") return NextResponse.json({ error: "Stock has already moved for this item, so serial or lot tracking can no longer change. Archive it and create a new item instead." }, { status: 409 });
    if (result.kind === "SKU_TAKEN") return NextResponse.json({ error: "Another item already uses that SKU." }, { status: 409 });
    if (result.kind === "ARCHIVE_BLOCKED") return NextResponse.json({ error: "This item still has stock on hand or reserved. Issue, transfer or adjust it to zero (and release its reservations) before archiving." }, { status: 409 });
    if (result.kind === "FORBIDDEN") return NextResponse.json({ error: "You may only issue or release reservations you created." }, { status: 403 });
    if (result.kind === "POP_REQUIRED") return NextResponse.json({ error: "Choose a PoP for this PoP stock location." }, { status: 400 });
    if (result.kind === "POP_NOT_ALLOWED") return NextResponse.json({ error: "Only PoP locations can be linked to a PoP asset." }, { status: 400 });
    if (result.kind === "POP_NOT_FOUND") return NextResponse.json({ error: "The selected PoP was not found in this organization." }, { status: 404 });
    if (result.kind === "ITEM_NOT_FOUND") return NextResponse.json({ error: "Inventory item not found or inactive." }, { status: 404 });
    if (result.kind === "LOCATION_NOT_FOUND") return NextResponse.json({ error: "One or more active stock locations were not found." }, { status: 404 });
    if (result.kind === "INCIDENT_NOT_FOUND") return NextResponse.json({ error: "The linked incident is not available to your role." }, { status: 404 });
    if (result.kind === "SURVEY_NOT_FOUND") return NextResponse.json({ error: "The linked survey is not available to your role." }, { status: 404 });
    if (result.kind === "PROJECT_NOT_FOUND") return NextResponse.json({ error: "The linked project was not found in this organization." }, { status: 404 });
    if (result.kind === "RESERVATION_NOT_FOUND") return NextResponse.json({ error: "The reservation is no longer open." }, { status: 409 });
    if (result.kind === "SERIAL_REQUIRED") return NextResponse.json({ error: "Serialized items require a serial number and quantity of exactly one." }, { status: 400 });
    if (result.kind === "SERIAL_NOT_ALLOWED") return NextResponse.json({ error: "Serial numbers can only be recorded for serialized items." }, { status: 400 });
    if (result.kind === "LOT_REQUIRED") return NextResponse.json({ error: "This item requires a lot code for every stock action." }, { status: 400 });
    if (result.kind === "LOT_NOT_ALLOWED") return NextResponse.json({ error: "This item is not configured for lot tracking." }, { status: 400 });
    if (result.kind === "LOT_MISMATCH") return NextResponse.json({ error: "The serial number is recorded against a different lot code." }, { status: 409 });
    if (result.kind === "SERIAL_ADJUSTMENT") return NextResponse.json({ error: "Serialized stock must be received, transferred, issued or returned individually; adjustments are not allowed." }, { status: 400 });
    if (result.kind === "SERIAL_EXISTS") return NextResponse.json({ error: "That serial number has already been received for this item." }, { status: 409 });
    if (result.kind === "SERIAL_NOT_AVAILABLE") return NextResponse.json({ error: "That serial number is not in stock at the selected location." }, { status: 409 });
    if (result.kind === "SERIAL_RESERVED") return NextResponse.json({ error: "That serial number already has an open reservation." }, { status: 409 });
    if (result.kind === "SERIAL_NOT_ISSUED") return NextResponse.json({ error: "That serialized item is not currently issued and cannot be returned." }, { status: 409 });
    if (result.kind === "SERIAL_NOT_AT_LOCATION") return NextResponse.json({ error: "That serial number is not held at the selected source location." }, { status: 409 });
    if (result.kind === "INSUFFICIENT_STOCK") {
      const none = Number(result.available) <= 0;
      return NextResponse.json({ error: none
        ? `There is no available ${result.unit} of this item at that location. Record a Receipt into a location first (or check the "from" location).`
        : `Only ${Number(result.available).toLocaleString("en-GB")} ${result.unit} available at that location (on hand minus reserved).` }, { status: 409 });
    }
    if (result.kind === "OPENING_SERIALIZED") return NextResponse.json({ error: "Serialized items are received one serial number at a time: create the item without opening stock, then record a Receipt for each unit." }, { status: 400 });
    if (result.kind === "BALANCE_CONFLICT") return NextResponse.json({ error: "The stock balance changed; refresh and try again." }, { status: 409 });
    return NextResponse.json({ error: "Inventory update conflicted with another stock change. Refresh and try again." }, { status: 409 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) {
      return NextResponse.json({ error: "Inventory changed concurrently or conflicts with an existing record. Refresh and try again." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "INVENTORY_CONFLICT") {
      return NextResponse.json({ error: "The stock balance changed; refresh and try again." }, { status: 409 });
    }
    throw error;
  }
}
