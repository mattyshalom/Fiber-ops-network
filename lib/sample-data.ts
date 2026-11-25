import { Prisma, InventoryMovementType } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Optional starter data for a new organization, so a new ISP can see how the app works before
 * entering its own network. Everything is labelled SAMPLE, and the exact rows created are recorded
 * in Organization.settings.sampleData so "Remove sample data" deletes those rows and nothing else.
 * Organizations created without it (and existing ones) are never touched.
 */
export type SampleDataRecord = { loadedAt: string; assets: string[]; items: string[]; locations: string[] };

const at = (lng: number, lat: number) => ({ type: "Point", coordinates: [lng, lat] });

export function sampleDataOf(settings: unknown): SampleDataRecord | null {
  const s = (settings && typeof settings === "object" ? settings : {}) as Record<string, unknown>;
  const v = s.sampleData as SampleDataRecord | undefined;
  return v && typeof v === "object" && Array.isArray(v.assets) ? v : null;
}

/** Load the sample inside the caller's transaction (organization creation). */
export async function loadSampleData(tx: Prisma.TransactionClient, organizationId: string, actorId: string): Promise<SampleDataRecord> {
  const sample = { sample: true };
  const pop = await tx.asset.create({ data: { organizationId, code: "SAMPLE-POP-01", name: "Sample PoP (Ikeja)", type: "POP", status: "COMMISSIONED", geometry: at(3.3515, 6.6018),
    properties: { ...sample, pop: { siteCode: "SAMPLE-POP-01", siteType: "INDOOR", readiness: "READY" } } } });
  const popLink = { popId: pop.id, pop: { parentPopId: pop.id } };
  const rack = await tx.asset.create({ data: { organizationId, code: "SAMPLE-RACK-01", name: "Sample 32U rack", type: "TERMINAL", status: "INSTALLED", geometry: at(3.3515, 6.6018),
    properties: { ...sample, ...popLink, equipmentType: "RACK" } } });
  const odf = await tx.asset.create({ data: { organizationId, code: "SAMPLE-ODF-01", name: "Sample 24-port ODF", type: "ODF", status: "INSTALLED", geometry: at(3.3515, 6.6018),
    properties: { ...sample, ...popLink, equipmentType: "ODF" } } });
  const fdt = await tx.asset.create({ data: { organizationId, code: "SAMPLE-FDT-01", name: "Sample FDT", type: "FDT", status: "INSTALLED", geometry: at(3.3542, 6.6041), properties: sample } });
  const fats = [];
  for (const [i, [lng, lat]] of [[3.3561, 6.6052], [3.3578, 6.6037], [3.3549, 6.6066]].entries()) {
    fats.push(await tx.asset.create({ data: { organizationId, code: `SAMPLE-FAT-0${i + 1}`, name: `Sample FAT ${i + 1}`, type: "FAT", status: i === 2 ? "PLANNED" : "INSTALLED", geometry: at(lng, lat), properties: sample } }));
  }

  const store = await tx.inventoryLocation.create({ data: { organizationId, code: "SAMPLE-STORE", name: "Sample main store", type: "WAREHOUSE" } });
  const stock = [
    { sku: "SAMPLE-CAB-12C", name: "Sample 12-core cable", category: "Fibre cable", unit: "m", qty: "2000", reorder: "500" },
    { sku: "SAMPLE-FAT-BOX", name: "Sample FAT box (16 port)", category: "Closures & boxes", unit: "pcs", qty: "10", reorder: "3" },
    { sku: "SAMPLE-DROP-100M", name: "Sample 100 m drop cable", category: "Drop cable", unit: "pcs", qty: "25", reorder: "10" },
  ];
  const items: string[] = [];
  for (const s of stock) {
    const item = await tx.inventoryItem.create({ data: { organizationId, sku: s.sku, name: s.name, category: s.category, unit: s.unit, reorderLevel: new Prisma.Decimal(s.reorder), description: "Sample item: remove it with \"Remove sample data\"." } });
    const quantity = new Prisma.Decimal(s.qty);
    await tx.inventoryBalance.create({ data: { organizationId, itemId: item.id, locationId: store.id, quantity } });
    await tx.inventoryMovement.create({ data: { organizationId, itemId: item.id, type: InventoryMovementType.RECEIPT, quantity, toLocationId: store.id, actorId, notes: "Sample data" } });
    items.push(item.id);
  }
  return { loadedAt: new Date().toISOString(), assets: [rack.id, odf.id, ...fats.map((f) => f.id), fdt.id, pop.id], items, locations: [store.id] };
}

export class SampleDataInUse extends Error {}

/** Delete exactly the recorded sample rows. Refuses (changes nothing) if the organization's own records now use one. */
export async function removeSampleData(organizationId: string, actorId: string) {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { settings: true } });
  const record = sampleDataOf(org?.settings);
  if (!record) return { removed: false as const };
  try {
    await prisma.$transaction(async (tx) => {
      const items = { organizationId, id: { in: record.items } };
      const itemIds = (await tx.inventoryItem.findMany({ where: items, select: { id: true } })).map((i) => i.id);
      await tx.inventoryReservation.deleteMany({ where: { organizationId, itemId: { in: itemIds } } });
      await tx.inventorySerialBalance.deleteMany({ where: { itemId: { in: itemIds } } });
      await tx.inventoryMovement.deleteMany({ where: { organizationId, itemId: { in: itemIds } } });
      await tx.inventoryBalance.deleteMany({ where: { organizationId, itemId: { in: itemIds } } });
      await tx.inventoryItem.deleteMany({ where: items });
      await tx.inventoryLocation.deleteMany({ where: { organizationId, id: { in: record.locations } } });
      // Equipment and boxes before the PoP; any record of their own pointing at one stops the removal.
      for (const id of record.assets) await tx.asset.deleteMany({ where: { organizationId, id } });
      const settings = { ...((org!.settings as Record<string, unknown>) ?? {}) };
      delete settings.sampleData;
      await tx.organization.update({ where: { id: organizationId }, data: { settings: settings as object } });
      await tx.auditEvent.create({ data: { organizationId, actorId, action: "SAMPLE_DATA_REMOVED", entityType: "Organization", entityId: organizationId,
        details: { label: `Sample data removed (${record.assets.length} map records, ${record.items.length} stock items, ${record.locations.length} store)`, searchText: "sample data removed" } } });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      throw new SampleDataInUse("Some sample records are now used by your own records (for example a cable, customer or stock moved to your own store). Unlink or delete those first, then try again.");
    }
    throw error;
  }
  return { removed: true as const };
}
