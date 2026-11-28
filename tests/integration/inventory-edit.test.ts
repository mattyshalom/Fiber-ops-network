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

describe("editing stock locations", () => {
  it("corrects code, name and type; codes stay unique; a PoP location needs its PoP", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const spare = (await post({ action: "CREATE_LOCATION", code: `FS-${a.tag}`, name: "Field store", type: "FIELD_STORE" })).body.id!;
    expect((await post({ action: "UPDATE_LOCATION", locationId: spare, code: `FS1-${a.tag}`, name: "Ikeja field store" })).status).toBe(200);
    expect(await prisma.inventoryLocation.findUniqueOrThrow({ where: { id: spare } })).toMatchObject({ code: `FS1-${a.tag}`, name: "Ikeja field store" });
    expect((await post({ action: "UPDATE_LOCATION", locationId: spare, code: `WH-${a.tag}` })).status).toBe(409); // the main store's code
    expect((await post({ action: "UPDATE_LOCATION", locationId: spare, type: "POP" })).status).toBe(400); // no PoP chosen
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { organizationId: a.id, action: "INVENTORY_LOCATION_UPDATED", entityId: spare } });
    expect((audit.details as { changes: Record<string, unknown> }).changes.name).toEqual({ from: "Field store", to: "Ikeja field store" });
    // An empty location can be archived and restored.
    expect((await post({ action: "UPDATE_LOCATION", locationId: spare, isActive: false })).status).toBe(200);
    expect((await post({ action: "UPDATE_LOCATION", locationId: spare, isActive: true })).status).toBe(200);
  });

  it("will not archive a location that holds stock; only managers, only this organization", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await post({ action: "UPDATE_LOCATION", locationId: ids.store, isActive: false })).status).toBe(409); // 5 drop cables received there
    await signInAs(a.users.ENGINEER);
    expect((await post({ action: "UPDATE_LOCATION", locationId: ids.store, name: "Nope" })).status).toBe(403);
    const b = await createOrg("Inventory location other");
    await signInAs(b.users.ORG_ADMIN);
    expect((await post({ action: "UPDATE_LOCATION", locationId: ids.store, name: "Nope" })).status).toBe(404);
  });
});

describe("receiving and moving stock (the mistakes seen in practice)", () => {
  it("refuses a quantity typed as the unit, with an explanation", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const r = await post({ action: "CREATE_ITEM", sku: `U-${a.tag}`, name: "96-core cable", category: "Fibre", unit: "3000m" });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("unit of measure");
    expect((await post({ action: "UPDATE_ITEM", itemId: ids.other, unit: "20PCS" })).status).toBe(400);
  });

  it("creates an item with its opening stock, ready to transfer to a PoP and issue to a project", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const created = await post({ action: "CREATE_ITEM", sku: `C96-${a.tag}`, name: "96-core cable", category: "Fibre", unit: "m", openingQuantity: "3000", openingLocationId: ids.store });
    expect(created.status).toBe(201);
    const cable = created.body.id!;
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { itemId: cable, locationId: ids.store } })).quantity.toString()).toBe("3000");
    expect(await prisma.inventoryMovement.count({ where: { itemId: cable, type: "RECEIPT" } })).toBe(1);
    const pop = (await post({ action: "CREATE_LOCATION", code: `POP-${a.tag}`, name: "Store at PoP", type: "FIELD_STORE" })).body.id!;
    expect((await post({ action: "MOVEMENT", itemId: cable, type: "TRANSFER", quantity: "1200", fromLocationId: ids.store, toLocationId: pop })).status).toBe(201);
    const project = await prisma.project.findFirst({ where: { organizationId: a.id }, select: { id: true } });
    expect((await post({ action: "MOVEMENT", itemId: cable, type: "ISSUE", quantity: "200", fromLocationId: pop, ...(project ? { projectId: project.id } : {}) })).status).toBe(201);
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { itemId: cable, locationId: pop } })).quantity.toString()).toBe("1000");
    // Too much: says how much there is.
    const tooMuch = await post({ action: "MOVEMENT", itemId: cable, type: "TRANSFER", quantity: "5000", fromLocationId: ids.store, toLocationId: pop });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error).toBe("Only 1,800 m available at that location (on hand minus reserved).");
  });

  it("explains an empty location and refuses opening stock for serialized items", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const empty = await post({ action: "MOVEMENT", itemId: ids.other, type: "ISSUE", quantity: "1", fromLocationId: ids.store });
    expect(empty.status).toBe(409);
    expect(empty.body.error).toContain("Record a Receipt");
    const serial = await post({ action: "CREATE_ITEM", sku: `ONT-${a.tag}`, name: "ONT", category: "CPE", unit: "pcs", serialized: true, openingQuantity: "5", openingLocationId: ids.store });
    expect(serial.status).toBe(400);
    expect(serial.body.error).toContain("one serial number at a time");
    expect(await prisma.inventoryItem.count({ where: { organizationId: a.id, sku: `ONT-${a.tag}` } })).toBe(0); // nothing half-created
  });
});

describe("restock: receive a delivery in one go", () => {
  it("adds quantities to existing items and creates new ones, all at once", async () => {
    const { POST: restock } = await import("@/app/api/inventory/restock/route");
    await signInAs(a.users.ORG_ADMIN);
    const cable = (await post({ action: "CREATE_ITEM", sku: `RS1-${a.tag}`, name: "Restock cable", category: "Fibre", unit: "m", openingQuantity: "100", openingLocationId: ids.store })).body.id!;
    const r = await readJson<{ received?: number; created?: number; error?: string }>(await restock(request("/api/inventory/restock", { body: {
      locationId: ids.store, notes: "Waybill 42",
      lines: [{ itemId: cable, quantity: "250" }],
      newItems: [{ sku: `RSN-${a.tag}`, name: "Patch cord SC/APC 3m", category: "Accessories", unit: "pcs", quantity: "40" }],
    } })));
    expect(r.status).toBe(201);
    expect([r.body.received, r.body.created]).toEqual([1, 1]);
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { itemId: cable, locationId: ids.store } })).quantity.toString()).toBe("350");
    const fresh = await prisma.inventoryItem.findFirstOrThrow({ where: { organizationId: a.id, sku: `RSN-${a.tag}` } });
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { itemId: fresh.id, locationId: ids.store } })).quantity.toString()).toBe("40");
    expect(await prisma.inventoryMovement.count({ where: { organizationId: a.id, notes: "Restock: Waybill 42" } })).toBe(2);
  });

  it("refuses the whole delivery if one line is wrong; serialized items and taken SKUs are turned away", async () => {
    const { POST: restock } = await import("@/app/api/inventory/restock/route");
    await signInAs(a.users.ORG_ADMIN);
    const ont = (await post({ action: "CREATE_ITEM", sku: `RSO-${a.tag}`, name: "ONT", category: "CPE", unit: "pcs", serialized: true })).body.id!;
    const before = await prisma.inventoryMovement.count({ where: { organizationId: a.id } });
    const serial = await readJson<{ error: string }>(await restock(request("/x", { body: { locationId: ids.store, lines: [{ itemId: ids.cable, quantity: "5" }, { itemId: ont, quantity: "2" }] } })));
    expect(serial.status).toBe(400);
    expect(serial.body.error).toContain("serial number");
    const dup = await readJson<{ error: string }>(await restock(request("/x", { body: { locationId: ids.store, newItems: [{ sku: `RSN-${a.tag}`, name: "Again", category: "X", unit: "pcs", quantity: "1" }] } })));
    expect(dup.status).toBe(409);
    expect(await prisma.inventoryMovement.count({ where: { organizationId: a.id } })).toBe(before); // nothing half-received
    await signInAs(a.users.ENGINEER);
    expect((await restock(request("/x", { body: { locationId: ids.store, lines: [{ itemId: ids.cable, quantity: "1" }] } })))!.status).toBe(403);
  });
});
