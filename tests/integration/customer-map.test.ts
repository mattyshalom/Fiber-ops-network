import { describe, expect, it } from "vitest";
import { GET as customerMap } from "@/app/api/customers/map/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Customers linked on a splitter port in Box records show the FAT that serves them on the map. */
describe("customers on the map", () => {
  it("a customer on a splitter port is served by that box, with its splitter and port", async () => {
    const a = await createOrg("Customer map");
    const o = a.id;
    const pt = { type: "Point", coordinates: [3.6, 6.6] };
    const fat = await prisma.asset.create({ data: { organizationId: o, code: `FAT-${a.tag}`, name: "FAT", type: "FAT", geometry: pt } });
    const cable = await prisma.asset.create({ data: { organizationId: o, code: `C-${a.tag}`, name: "C", type: "CABLE", geometry: { type: "LineString", coordinates: [[3.59, 6.59], [3.6, 6.6]] } } });
    const strand = await prisma.fiberStrand.create({ data: { organizationId: o, cableId: cable.id, number: 1 } });
    await prisma.fiberEndpoint.create({ data: { organizationId: o, strandId: strand.id, end: "A" } });
    const input = await prisma.fiberEndpoint.create({ data: { organizationId: o, strandId: strand.id, end: "B", assetId: fat.id } });
    const customer = await prisma.customer.create({ data: { organizationId: o, accountRef: `IFB-${a.tag}`, name: "Kemi", latitude: 6.601, longitude: 3.601 } });
    const splitter = await prisma.opticalSplitter.create({ data: { organizationId: o, boxId: fat.id, name: "SPL", ratio: 8, kind: "PLC", status: "COMMISSIONED", inputEndpointId: input.id } });
    await prisma.splitterOutput.create({ data: { organizationId: o, splitterId: splitter.id, number: 5, customerId: customer.id } });
    await signInAs(a.users.ORG_ADMIN);
    const r = await readJson<Array<{ name: string; fat: { code: string } | null; portNumber: number | null; splitter: string | null; status: string; chain: Array<{ code: string }> }>>(await customerMap());
    const kemi = r.body.find((c) => c.name === "Kemi")!;
    expect(kemi.fat?.code).toBe(`FAT-${a.tag}`);
    expect([kemi.splitter, kemi.portNumber]).toEqual(["SPL", 5]);
    expect(kemi.status).not.toBe("UNASSIGNED");
    expect(kemi.chain[0].code).toBe(`FAT-${a.tag}`);
  });
});
