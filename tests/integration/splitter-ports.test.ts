import { beforeAll, describe, expect, it } from "vitest";
import { POST as createAsset } from "@/app/api/assets/route";
import { POST as createSplitter } from "@/app/api/splitters/route";
import { PATCH as updateSplitter } from "@/app/api/splitters/[id]/route";
import { GET as portFibre } from "@/app/api/nms/interfaces/[id]/fibre/route";
import { PATCH as patchInterface } from "@/app/api/nms/interfaces/[id]/route";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** ODF ─FEED(4)─ FAT [PLC 1:8, ports]; customer Ngozi on port 3; OLT PON port lights FEED F01. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const add = async (body: Record<string, unknown>) => (await readJson<{ id: string }>(await createAsset(request("/api/assets", { body })))).body.id;
const end = (cableId: string, number: number, e: string) => prisma.fiberEndpoint.findFirstOrThrow({ where: { end: e, strand: { cableId, number } } });

beforeAll(async () => {
  a = await createOrg("Splitter ports");
  await signInAs(a.users.ORG_ADMIN);
  const t = a.tag;
  ids.pop = await add({ code: `POP-${t}`, name: "PoP", type: "POP", geometry: { type: "Point", coordinates: [3.5, 6.5] } });
  ids.odf = (await prisma.asset.create({ data: { organizationId: a.id, code: `ODF-${t}`, name: "ODF", type: "ODF", geometry: { type: "Point", coordinates: [3.5, 6.5] }, properties: { popId: ids.pop, pop: { parentPopId: ids.pop } } } })).id;
  ids.fat = await add({ code: `FAT-${t}`, name: "FAT", type: "FAT", geometry: { type: "Point", coordinates: [3.502, 6.501] } });
  ids.feed = await add({ code: `FEED-${t}`, name: "Feeder", type: "CABLE", strandCount: 4, geometry: { type: "LineString", coordinates: [[3.5, 6.5], [3.502, 6.501]] } });
  ids.customer = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `IFB-${t}`, name: "Ngozi" } })).id;
});

describe("splitters with a type and customer ports", () => {
  it("creates a PLC 1:8 in a FAT whose outputs are all ports, fed by a core", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const input = await end(ids.feed, 1, "B");
    const r = await readJson<{ id: string; kind: string; connector: string; outputs: Array<{ number: number; endpointId: string | null }> }>(await createSplitter(request("/api/splitters", {
      body: { boxId: ids.fat, name: "SPL-1", ratio: 8, kind: "PLC", connector: "SC/APC", inputEndpointId: input.id } })));
    expect(r.status).toBe(201);
    ids.splitter = r.body.id;
    expect([r.body.kind, r.body.connector]).toEqual(["PLC", "SC/APC"]);
    expect(r.body.outputs.map((o) => [o.number, o.endpointId])).toEqual(Array.from({ length: 8 }, (_, i) => [i + 1, null]));
  });

  it("links a customer to port 3; the OLT port's impact reaches them once commissioned", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const port3 = await prisma.splitterOutput.findFirstOrThrow({ where: { splitterId: ids.splitter, number: 3 } });
    expect((await updateSplitter(request("/x", { method: "PATCH", body: { outputCustomers: [{ outputId: port3.id, customerId: ids.customer }] } }), params({ id: ids.splitter })))!.status).toBe(200);
    expect((await updateSplitter(request("/x", { method: "PATCH", body: { status: "COMMISSIONED" } }), params({ id: ids.splitter })))!.status).toBe(200);
    const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "olt", kind: "OLT", managementIp: "10.9.9.9", siteAssetId: ids.pop } });
    const pon = await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: olt.id, ifIndex: 1, name: "gpon0/1", adminStatus: "up", operStatus: "up" } });
    expect((await patchInterface(request("/x", { method: "PATCH", body: { fiberEndpointId: (await end(ids.feed, 1, "A")).id } }), params({ id: pon.id })))!.status).toBe(200);
    const f = await readJson<{ impact: { customers: Array<{ name: string; via: string }>; stops: unknown[] } }>(await portFibre(request("/x"), params({ id: pon.id })));
    expect(f.body.impact.customers.map((c) => c.name)).toEqual(["Ngozi"]);
    expect(f.body.impact.customers[0].via).toContain("SPL-1 port 3");
    expect(f.body.impact.stops).toEqual([]); // the splitter is not "where the records stop"
  });

  it("changing the ratio adds ports, and will not drop a port that has a customer", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const input = await end(ids.feed, 2, "B");
    const s2 = (await readJson<{ id: string }>(await createSplitter(request("/x", { body: { boxId: ids.fat, name: "SPL-2", ratio: 4, inputEndpointId: input.id } })))).body.id;
    await signInAs(a.users.ORG_ADMIN);
    expect((await updateSplitter(request("/x", { method: "PATCH", body: { ratio: 8 } }), params({ id: s2 })))!.status).toBe(200);
    expect(await prisma.splitterOutput.count({ where: { splitterId: s2 } })).toBe(8);
    const p8 = await prisma.splitterOutput.findFirstOrThrow({ where: { splitterId: s2, number: 8 } });
    await updateSplitter(request("/x", { method: "PATCH", body: { outputCustomers: [{ outputId: p8.id, customerId: ids.customer }] } }), params({ id: s2 }));
    expect((await updateSplitter(request("/x", { method: "PATCH", body: { ratio: 4 } }), params({ id: s2 })))!.status).toBe(409);
    expect(await prisma.splitterOutput.count({ where: { splitterId: s2 } })).toBe(8);
  });
});
