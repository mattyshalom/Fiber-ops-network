import { beforeAll, describe, expect, it } from "vitest";
import { POST as createAsset } from "@/app/api/assets/route";
import { GET, POST } from "@/app/api/assistant/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/**
 * PoP(ODF) ─BH(12)─ DOME ─D1(8)─ FAT1 ─D2(8)─ FAT2.   FAT1 is fed (route + splitter, done by hand);
 * FAT2 is not; customer Ada sits next to FAT2, a duplicate "ADA OKON" copy has the location.
 */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const P = { pop: [3.5, 6.5], dome: [3.502, 6.501], fat1: [3.504, 6.502], fat2: [3.506, 6.503] } as const;
const add = async (body: Record<string, unknown>) => (await readJson<{ id: string }>(await createAsset(request("/api/assets", { body })))).body.id;
const pt = (c: readonly number[]) => ({ type: "Point", coordinates: [...c] });
const ln = (x: readonly number[], y: readonly number[]) => ({ type: "LineString", coordinates: [[...x], [...y]] });
type Data = { suggestions: Array<{ key: string; kind: string; title: string }>; notes: string[]; health: { score: number; boxes: { fed: number; serving: number } } };
const get = async () => (await readJson<Data>(await GET())).body;
const post = async (body: Record<string, unknown>) => readJson<{ results?: Array<{ ok: boolean; message: string }>; error?: string }>(await POST(request("/api/assistant", { body })));
const end = (cableId: string, n: number, boxId: string) => prisma.fiberEndpoint.findFirstOrThrow({ where: { assetId: boxId, strand: { cableId, number: n } } });

beforeAll(async () => {
  a = await createOrg("Assistant");
  await signInAs(a.users.ORG_ADMIN);
  const t = a.tag, o = a.id;
  ids.pop = await add({ code: `POP-${t}`, name: "PoP", type: "POP", geometry: pt(P.pop) });
  ids.dome = await add({ code: `DOME-${t}`, name: "Dome", type: "CLOSURE", geometry: pt(P.dome) });
  ids.fat1 = await add({ code: `FAT-001-${t}`, name: "FAT 1", type: "FAT", geometry: pt(P.fat1) });
  ids.fat2 = await add({ code: `FAT-002-${t}`, name: "FAT 2", type: "FAT", geometry: pt(P.fat2) });
  ids.bh = await add({ code: `BH-${t}`, name: "BH", type: "CABLE", strandCount: 12, geometry: ln(P.pop, P.dome) });
  ids.d1 = await add({ code: `D1-${t}`, name: "D1", type: "CABLE", strandCount: 8, geometry: ln(P.dome, P.fat1) });
  ids.d2 = await add({ code: `D2-${t}`, name: "D2", type: "CABLE", strandCount: 8, geometry: ln(P.fat1, P.fat2) });
  // FAT1 fed by hand: BH F01 ↔ D1 F01 at the dome, FBT 1:8 on D1 F01 at FAT1.
  const x = await prisma.fiberConnection.create({ data: { organizationId: o, endpointAId: (await end(ids.bh, 1, ids.dome)).id, endpointBId: (await end(ids.d1, 1, ids.dome)).id, assetId: ids.dome, status: "COMMISSIONED" } });
  await prisma.fiberConnectionEndpoint.createMany({ data: [{ organizationId: o, connectionId: x.id, endpointId: x.endpointAId, side: "A" }, { organizationId: o, connectionId: x.id, endpointId: x.endpointBId, side: "B" }] });
  const s = await prisma.opticalSplitter.create({ data: { organizationId: o, boxId: ids.fat1, name: "FAT/001/SPLITTER", ratio: 8, kind: "FBT", connector: "SC/APC", status: "COMMISSIONED", inputEndpointId: (await end(ids.d1, 1, ids.fat1)).id,
    outputs: { create: Array.from({ length: 8 }, (_, i) => ({ organizationId: o, number: i + 1 })) } } });
  ids.s1 = s.id;
  ids.ada = (await prisma.customer.create({ data: { organizationId: o, accountRef: `AC100-${t}`, name: "AC100-ADA-OKON" } })).id;
  ids.copy = (await prisma.customer.create({ data: { organizationId: o, accountRef: "AC100 ADA OKON", name: "ADA OKON", latitude: 6.5031, longitude: 3.5061 } })).id;
});

describe("network assistant", () => {
  it("learns the organization's conventions and suggests feeding the unfed FAT from the upstream splitter", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const d = await get();
    expect(d.notes[0]).toContain("FBT 1:8");
    expect(d.health.boxes).toEqual({ fed: 1, serving: 2 });
    const kinds = d.suggestions.map((s) => s.kind);
    expect(kinds).toContain("FEED_FROM_SPLITTER");
    expect(kinds).toContain("MERGE_CUSTOMER");
    // Feeds and merges need an administrator.
    const feed = d.suggestions.find((s) => s.kind === "FEED_FROM_SPLITTER")!;
    expect((await post({ action: "apply", keys: [feed.key] })).body.results?.[0].ok).toBe(false);
  });

  it("applies the feed, then suggests the splitter there in the usual type, then links the customer", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const merge = (await get()).suggestions.find((s) => s.kind === "MERGE_CUSTOMER")!;
    expect((await post({ action: "apply", keys: [merge.key] })).body.results?.[0].ok).toBe(true);
    expect(await prisma.customer.count({ where: { id: ids.copy } })).toBe(0);
    expect((await prisma.customer.findUniqueOrThrow({ where: { id: ids.ada } })).latitude).toBeCloseTo(6.5031);

    const feed = (await get()).suggestions.find((s) => s.kind === "FEED_FROM_SPLITTER")!;
    expect((await post({ action: "apply", keys: [feed.key] })).body.results?.[0].ok).toBe(true);
    const port8 = await prisma.splitterOutput.findFirstOrThrow({ where: { splitterId: ids.s1, number: 8 } });
    expect(port8.endpointId).not.toBeNull(); // the highest free port, as learned

    const split = (await get()).suggestions.find((s) => s.kind === "ADD_SPLITTER" && s.title.includes(`FAT-002-${a.tag}`))!;
    expect((await post({ action: "apply", keys: [split.key] })).body.results?.[0].ok).toBe(true);
    const s2 = await prisma.opticalSplitter.findFirstOrThrow({ where: { boxId: ids.fat2 } });
    expect([s2.kind, s2.ratio, s2.connector, s2.status]).toEqual(["FBT", 8, "SC/APC", "COMMISSIONED"]);

    const link = (await get()).suggestions.find((s) => s.kind === "LINK_CUSTOMER")!;
    expect(link.title).toContain(`FAT-002-${a.tag}`);
    expect((await post({ action: "apply", keys: [link.key] })).body.results?.[0].ok).toBe(true);
    expect(await prisma.splitterOutput.count({ where: { splitterId: s2.id, customerId: ids.ada } })).toBe(1);
    expect((await get()).health.boxes).toEqual({ fed: 2, serving: 2 });
  });

  it("matches an ONT whose description carries the account number", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `olt-${a.tag}`, kind: "OLT", managementIp: "10.77.0.1", siteAssetId: ids.pop } });
    const ont = await prisma.nmsOnt.create({ data: { organizationId: a.id, deviceId: olt.id, ponIfIndex: 1, ontId: 7, serial: "ZTEGTEST0001", description: "AC-100-ESTATE-2", status: "ONLINE" } });
    const s = (await get()).suggestions.find((x) => x.kind === "MATCH_ONT")!;
    expect(s.title).toContain("AC100-ADA-OKON");
    expect((await post({ action: "apply", keys: [s.key] })).body.results?.[0].ok).toBe(true);
    expect((await prisma.nmsOnt.findUniqueOrThrow({ where: { id: ont.id } })).customerId).toBe(ids.ada);
  });

  it("reads an ONT's description from the OLT's ONU interface name when the ONT has none", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const bea = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `AC200-${a.tag}`, name: "AC200-BEATRICE-ODU" } });
    const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `vsol-${a.tag}`, kind: "OLT", managementIp: "10.77.0.2", siteAssetId: ids.pop } });
    await prisma.nmsInterface.createMany({ data: [
      { organizationId: a.id, deviceId: olt.id, ifIndex: 4, name: "GPON0/1", adminStatus: "up", operStatus: "up" },
      { organizationId: a.id, deviceId: olt.id, ifIndex: 9, name: "GPON01ONU5 AC200-BEATRICE-ODU-ESTATE", adminStatus: "up", operStatus: "up" },
    ] });
    const ont = await prisma.nmsOnt.create({ data: { organizationId: a.id, deviceId: olt.id, ponIfIndex: 4, ontId: 5, serial: "ZTEGTEST0005", status: "ONLINE" } });
    const s = (await get()).suggestions.find((x) => x.kind === "MATCH_ONT" && x.title.includes("ZTEGTEST0005"))!;
    expect(s.title).toContain("AC200-BEATRICE-ODU");
    expect((await post({ action: "apply", keys: [s.key] })).body.results?.[0].ok).toBe(true);
    expect((await prisma.nmsOnt.findUniqueOrThrow({ where: { id: ont.id } })).customerId).toBe(bea.id);
  });

  it("the fast customer-reach check agrees with the full search for every PoP strand end", async () => {
    const { assistantContext, learnAndMeasure, servesCustomersSlow } = await import("@/lib/network-assistant");
    const ctx = await assistantContext(a.id);
    const inputs = new Set(ctx.splitters.filter((s) => s.status === "COMMISSIONED" && s.outputs.some((o) => o.customerId)).map((s) => s.inputEndpointId));
    const slow = ctx.net.ends.filter((e) => e.assetId && ctx.popBoxes.has(e.assetId) && servesCustomersSlow(ctx, e, inputs)).length;
    expect((await learnAndMeasure(a.id, ctx)).health.odfCores.carryingCustomers).toBe(slow);
    expect(slow).toBeGreaterThan(0);
  });

  it("remembers dismissals and can show them again; is scoped to the organization", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const before = (await get()).suggestions;
    if (before.length) {
      await post({ action: "dismiss", key: before[0].key, reason: "Not how we patch" });
      expect((await get()).suggestions.some((s) => s.key === before[0].key)).toBe(false);
      await post({ action: "restore" });
      expect((await get()).suggestions.some((s) => s.key === before[0].key)).toBe(true);
    }
    const other = await createOrg("Assistant other");
    await signInAs(other.users.ORG_ADMIN);
    expect((await get()).suggestions).toEqual([]);
    expect((await post({ action: "apply", keys: [`FEED_FROM_SPLITTER:${ids.fat2}`] })).body.results?.[0].ok).toBe(false);
  });
});
