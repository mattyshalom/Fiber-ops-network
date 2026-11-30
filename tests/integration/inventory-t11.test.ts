import { beforeAll, describe, expect, it } from "vitest";
import { POST as inventoryPost } from "@/app/api/inventory/route";
import { GET as alertsGet, PUT as alertsPut } from "@/app/api/inventory/alerts/route";
import { GET as exportGet } from "@/app/api/inventory/export/route";
import { POST as restock } from "@/app/api/inventory/restock/route";
import { GET as suppliersGet, PATCH as suppliersPatch, POST as suppliersPost } from "@/app/api/inventory/suppliers/route";
import { GET as billingExport } from "@/app/api/billing/export/route";
import { GET as summaryGet } from "@/app/api/summary/route";
import { lowStockMessage, sendDueLowStockAlerts, stockLevels } from "@/lib/inventory-stock";
import { monthRange } from "@/lib/reports/summary";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** T11: suppliers, purchase cost and warranty, low-stock alerts, Excel exports, management summary. */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const post = (body: unknown, method = "POST") => request("/x", { method, body });

beforeAll(async () => {
  a = await createOrg("Inventory T11");
  b = await createOrg("Inventory T11 other");
  ids.store = (await prisma.inventoryLocation.create({ data: { organizationId: a.id, code: `WH-${a.tag}`, name: "Main store" } })).id;
  ids.onu = (await prisma.inventoryItem.create({ data: { organizationId: a.id, sku: `ONU-${a.tag}`, name: "VSOL ONU", category: "ONU", unit: "pcs", serialized: true, warrantyMonths: 12, reorderLevel: 2 } })).id;
  ids.cable = (await prisma.inventoryItem.create({ data: { organizationId: a.id, sku: `DROP-${a.tag}`, name: "Drop cable", category: "Cable", unit: "m", reorderLevel: 500 } })).id;
});

describe("suppliers", () => {
  it("inventory managers add and archive suppliers; engineers only see them", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await suppliersPost(post({ name: "Fibre Supplies Ltd" })))!.status).toBe(403);
    await signInAs(a.users.NETWORK_PLANNER);
    const r = await readJson<{ id: string }>(await suppliersPost(post({ name: "Fibre Supplies Ltd", phone: "0700 000 0000", email: "" })));
    expect(r.status).toBe(201);
    ids.supplier = r.body.id;
    expect((await suppliersPost(post({ name: "Fibre Supplies Ltd" })))!.status).toBe(409);
    expect((await suppliersPatch(post({ id: ids.supplier, contactName: "Bola" }, "PATCH")))!.status).toBe(200);
    await signInAs(b.users.ORG_ADMIN);
    expect((await suppliersPatch(post({ id: ids.supplier, isActive: false }, "PATCH")))!.status).toBe(404);
    expect((await readJson<unknown[]>(await suppliersGet())).body).toEqual([]);
  });
});

describe("purchases", () => {
  it("a serial received from a supplier carries its cost and warranty; the item's cost follows the last price", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const r = await inventoryPost(post({ action: "MOVEMENT", itemId: ids.onu, type: "RECEIPT", quantity: "1", toLocationId: ids.store, serialNumber: "VSOL0000T111", supplierId: ids.supplier, purchaseRef: "INV-778", unitCostKobo: 2_500_000 }));
    expect(r!.status).toBe(201);
    const serial = await prisma.inventorySerialBalance.findFirstOrThrow({ where: { serialNumber: "VSOL0000T111" } });
    expect(serial).toMatchObject({ supplierId: ids.supplier, unitCostKobo: 2_500_000 });
    const months = (serial.warrantyUntil!.getTime() - serial.purchasedAt!.getTime()) / (30.4 * 86_400_000);
    expect(months).toBeGreaterThan(11.5); expect(months).toBeLessThan(12.5);
    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: ids.onu } })).unitCostKobo).toBe(2_500_000);
    expect(await prisma.inventoryMovement.findFirstOrThrow({ where: { itemId: ids.onu, type: "RECEIPT" } })).toMatchObject({ purchaseRef: "INV-778", supplierId: ids.supplier });
    // Another organization's supplier is refused.
    const other = await prisma.inventorySupplier.create({ data: { organizationId: b.id, name: "Not ours" } });
    expect((await inventoryPost(post({ action: "MOVEMENT", itemId: ids.onu, type: "RECEIPT", quantity: "1", toLocationId: ids.store, serialNumber: "VSOL0000T112", supplierId: other.id })))!.status).toBe(404);
  });

  it("a delivery records the supplier, invoice and cost per line", async () => {
    const r = await restock(post({ locationId: ids.store, supplierId: ids.supplier, purchaseRef: "DN-55", lines: [{ itemId: ids.cable, quantity: "300", unitCostKobo: 15_000 }] }));
    expect(r!.status).toBe(201);
    expect(await prisma.inventoryMovement.findFirstOrThrow({ where: { itemId: ids.cable, type: "RECEIPT" } })).toMatchObject({ purchaseRef: "DN-55", unitCostKobo: 15_000, supplierId: ids.supplier });
    expect(await prisma.inventoryItem.findUniqueOrThrow({ where: { id: ids.cable } })).toMatchObject({ unitCostKobo: 15_000, supplierId: ids.supplier });
  });
});

describe("low stock", () => {
  it("items at or under their reorder level are low; value is at the last cost", async () => {
    const lines = await stockLevels(a.id);
    expect(lines.find((l) => l.id === ids.cable)).toMatchObject({ onHand: 300, available: 300, low: true, valueKobo: 300 * 15_000 });
    expect(lines.find((l) => l.id === ids.onu)).toMatchObject({ onHand: 1, low: true, valueKobo: 2_500_000 });
    expect(lowStockMessage("Test ISP", lines)).toMatch(/2 items low on stock[\s\S]*Drop cable/);
    expect(lowStockMessage("Test ISP", lines.map((l) => ({ ...l, low: false })))).toBeNull();
  });

  it("the daily message goes once a day, after its time, to managers who connected Telegram", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await alertsPut(post({ enabled: true, at: "08:00", toManagers: true, groupIds: [] }, "PUT")))!.status).toBe(200);
    await prisma.nmsAlertPreference.create({ data: { userId: a.users.ORG_ADMIN.id, organizationId: a.id, telegram: true, telegramChatId: "555001" } });
    await prisma.nmsAlertPreference.create({ data: { userId: a.users.ACCOUNTS.id, organizationId: a.id, telegram: true, telegramChatId: "555002" } });
    const sent: Array<{ chat: string; html: string }> = [];
    const send = async (chat: string, html: string) => { sent.push({ chat, html }); };
    const morning = new Date("2026-12-02T06:30:00Z"); // 07:30 in Lagos: too early
    expect((await sendDueLowStockAlerts(morning, send)).find((r) => r.organizationId === a.id)).toBeUndefined();
    const later = new Date("2026-12-02T08:30:00Z");
    expect((await sendDueLowStockAlerts(later, send)).find((r) => r.organizationId === a.id)).toMatchObject({ low: 2, sent: 1 });
    expect(sent.map((s) => s.chat)).toEqual(["555001"]); // Accounts is not an inventory manager
    expect((await sendDueLowStockAlerts(new Date(later.getTime() + 3_600_000), send)).find((r) => r.organizationId === a.id)).toBeUndefined();
    const view = await readJson<{ enabled: boolean; recipients: number; low: unknown[] }>(await alertsGet());
    expect(view.body).toMatchObject({ enabled: true, recipients: 1 });
    expect(view.body.low).toHaveLength(2);
  });
});

describe("exports and the summary", () => {
  it("the inventory exports as an Excel file", async () => {
    await signInAs(a.users.ENGINEER);
    const r = await exportGet();
    expect(r!.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const bytes = Buffer.from(await r!.arrayBuffer());
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
  });

  it("billing exports are for Accounts and administrators", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await billingExport(request("/api/billing/export?months=1")))!.status).toBe(403);
    await signInAs(a.users.ACCOUNTS);
    const r = await billingExport(request("/api/billing/export?months=1"));
    expect(r!.status).toBe(200);
    expect(r!.headers.get("content-disposition")).toMatch(/billing-.*\.xlsx/);
  });

  it("the management summary: administrators and Accounts; sections per module; PDF and Excel", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await summaryGet(request("/api/summary")))!.status).toBe(403);
    await signInAs(a.users.ACCOUNTS);
    const s = await readJson<{ month: string; sections: Array<{ key: string; figures: Array<{ label: string; value: number }> }> }>(await summaryGet(request("/api/summary?month=2026-12")));
    expect(s.body.month).toBe("2026-12");
    const inv = s.body.sections.find((x) => x.key === "inventory");
    expect(inv?.figures.find((f) => f.label.startsWith("Stock value"))?.value).toBe((300 * 15_000 + 2_500_000) / 100);
    expect(inv?.figures.find((f) => f.label === "Items low on stock")?.value).toBe(2);
    const pdf = await summaryGet(request("/api/summary?month=2026-12&format=pdf"));
    expect(Buffer.from(await pdf!.arrayBuffer()).subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
    const xlsx = await summaryGet(request("/api/summary?month=2026-12&format=xlsx"));
    expect(xlsx!.headers.get("content-disposition")).toMatch(/summary-2026-12\.xlsx/);
  });

  it("months follow the organization's time zone", () => {
    const r = monthRange("2026-12", new Date(), "Africa/Lagos");
    expect(r).toEqual({ label: "2026-12", from: new Date("2026-11-30T23:00:00Z"), to: new Date("2026-12-31T23:00:00Z") });
    expect(monthRange("2026-13", new Date("2026-12-15T12:00:00Z"), "Africa/Lagos").label).toBe("2026-12");
  });
});
