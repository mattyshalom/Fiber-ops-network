import { beforeAll, describe, expect, it } from "vitest";
import { POST as inventory } from "@/app/api/inventory/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Correcting catalog items after creation: edit, tracking and SKU rules, archive / restore. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const post = async (body: Record<string, unknown>) => readJson<{ id?: string; error?: string }>(await inventory(request("/api/inventory", { body })));
const item = (sku: string, extra: Record<string, unknown> = {}) => post({ action: "CREATE_ITEM", sku, name: "Drop cable 2-core", category: "Fibre", unit: "m", ...extra });

beforeAll(async () => {
  a = await createOrg("Inventory edit");
  await signInAs(a.users.ORG_ADMIN);
  ids.cable = (await item(`CBL-${a.tag}`)).body.id!;
  ids.other = (await item(`OTH-${a.tag}`, { name: "Splice tray" })).body.id!;
  ids.store = (await post({ action: "CREATE_LOCATION", code: `WH-${a.tag}`, name: "Main store", type: "WAREHOUSE" })).body.id!;
});

describe("editing catalog items", () => {
  it("corrects the name, SKU, category, unit, reorder level and tracking before any stock moves", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const r = await post({ action: "UPDATE_ITEM", itemId: ids.cable, name: "Drop cable 1-core", sku: `DRP-${a.tag}`, category: "Fibre cable", unit: "km", reorderLevel: "2.5", trackLot: true, description: "G.657A2" });
    expect(r.status).toBe(200);
    const saved = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: ids.cable } });
    expect({ name: saved.name, sku: saved.sku, unit: saved.unit, trackLot: saved.trackLot, reorder: saved.reorderLevel.toString(), description: saved.description })
      .toEqual({ name: "Drop cable 1-core", sku: `DRP-${a.tag}`, unit: "km", trackLot: true, reorder: "2.5", description: "G.657A2" });
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { organizationId: a.id, action: "INVENTORY_ITEM_UPDATED", entityId: ids.cable } });
    expect((audit.details as { changes: Record<string, { from: unknown; to: unknown }> }).changes.name).toEqual({ from: "Drop cable 2-core", to: "Drop cable 1-core" });
  });

  it("refuses an SKU another item uses", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.other, sku: `DRP-${a.tag}` })).status).toBe(409);
  });

  it("fixes tracking once stock has moved, and blocks archiving while stock is held", async () => {
    await signInAs(a.users.ORG_ADMIN);
    await post({ action: "UPDATE_ITEM", itemId: ids.cable, trackLot: false });
    expect((await post({ action: "MOVEMENT", itemId: ids.cable, type: "RECEIPT", quantity: "5", toLocationId: ids.store })).status).toBe(201);
    const locked = await post({ action: "UPDATE_ITEM", itemId: ids.cable, serialized: true });
    expect(locked.status).toBe(409);
    expect(locked.body.error).toContain("tracking can no longer change");
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.cable, name: "Drop cable 1-core LSZH" })).status).toBe(200); // other fields still editable
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.cable, isActive: false })).status).toBe(409);
  });

  it("archives an item without stock and restores it; archived items take no stock actions", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.other, isActive: false })).status).toBe(200);
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: ids.other } })).isActive).toBe(false);
    expect((await post({ action: "MOVEMENT", itemId: ids.other, type: "RECEIPT", quantity: "1", toLocationId: ids.store })).status).toBe(404);
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.other, isActive: true })).status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: { in: ["INVENTORY_ITEM_ARCHIVED", "INVENTORY_ITEM_RESTORED"] } } })).toBe(2);
  });

  it("is for inventory managers only, and only this organization's items", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.other, name: "Nope" })).status).toBe(403);
    const b = await createOrg("Inventory edit other");
    await signInAs(b.users.ORG_ADMIN);
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.other, name: "Nope" })).status).toBe(404);
  });
});
