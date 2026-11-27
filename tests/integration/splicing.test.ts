import { beforeAll, describe, expect, it } from "vitest";
import { POST as createAsset } from "@/app/api/assets/route";
import { GET, POST } from "@/app/api/splicing/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Splicing by joint: PoP ─BH(12)─ DOME ─SPAN(12)─ FDT, and DOME ─DROP(4)─ FAT. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const P = { pop: [3.35, 6.66], dome: [3.352, 6.662], fdt: [3.354, 6.664], fat: [3.353, 6.665] } as const;
const add = async (body: Record<string, unknown>) => (await readJson<{ id: string }>(await createAsset(request("/api/assets", { body })))).body.id;
const pt = (c: readonly number[]) => ({ type: "Point", coordinates: [...c] });
const ln = (x: readonly number[], y: readonly number[]) => ({ type: "LineString", coordinates: [[...x], [...y]] });
type Joints = { joints: Array<{ id: string; code: string; hops: number | null; cables: Array<{ cableId: string; code: string; fromPopSide: boolean; free: number; otherEnd: { code: string } | null }> }> };
const post = async (body: Record<string, unknown>) => readJson<{ created?: number; count?: number; error?: string }>(await POST(request("/api/splicing", { body })));
const detail = async (jointId: string) => (await readJson<{ groups: Array<{ status: string; ranges: string[]; count: number; ids: string[] }> }>(await GET(request(`/api/splicing?jointId=${jointId}`)))).body;

beforeAll(async () => {
  a = await createOrg("Splicing");
  await signInAs(a.users.ORG_ADMIN);
  const t = a.tag;
  ids.pop = await add({ code: `POP-${t}`, name: "PoP", type: "POP", geometry: pt(P.pop) });
  ids.dome = await add({ code: `DOME-${t}`, name: "Dome", type: "CLOSURE", geometry: pt(P.dome) });
  ids.fdt = await add({ code: `FDT-${t}`, name: "FDT", type: "FDT", geometry: pt(P.fdt) });
  ids.fat = await add({ code: `FAT-${t}`, name: "FAT", type: "FAT", geometry: pt(P.fat) });
  ids.bh = await add({ code: `BH-${t}`, name: "Backhaul", type: "CABLE", strandCount: 12, geometry: ln(P.pop, P.dome) });
  ids.span = await add({ code: `SPAN-${t}`, name: "Span", type: "CABLE", strandCount: 12, geometry: ln(P.dome, P.fdt) });
  ids.drop = await add({ code: `DROP-${t}`, name: "Drop", type: "CABLE", strandCount: 4, geometry: ln(P.dome, P.fat) });
});

describe("splicing by joint", () => {
  it("lists joints outward from the PoP with the cables at each and which one comes from the PoP", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const { body } = await readJson<Joints>(await GET(request("/api/splicing")));
    const dome = body.joints.find((j) => j.id === ids.dome)!;
    expect(dome.hops).toBe(1);
    expect(dome.cables.map((c) => c.code)).toEqual([`BH-${a.tag}`, `DROP-${a.tag}`, `SPAN-${a.tag}`]); // PoP side first
    expect(dome.cables[0].fromPopSide).toBe(true);
    expect(dome.cables.find((c) => c.cableId === ids.drop)!.otherEnd?.code).toBe(`FAT-${a.tag}`);
    expect(body.joints[0].id).toBe(ids.pop);
  });

  it("splices a range in one step and groups it into ranges", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    expect((await post({ action: "propose", jointId: ids.dome, cableAId: ids.bh, startA: 1, cableBId: ids.span, startB: 1, count: 8 })).body.created).toBe(8);
    expect((await post({ action: "propose", jointId: ids.dome, cableAId: ids.bh, startA: 9, cableBId: ids.drop, startB: 1, count: 4 })).body.created).toBe(4);
    const d = await detail(ids.dome);
    // Each group reads in cable-code order: BH F09–F12 → DROP F01–F04.
    expect(d.groups.map((g) => [g.ranges.join(","), g.count]).sort()).toEqual([["F01–F08 → F01–F08", 8], ["F09–F12 → F01–F04", 4]]);
  });

  it("refuses the whole range if any core is taken, or the cable does not end at the joint", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const clash = await post({ action: "propose", jointId: ids.dome, cableAId: ids.span, startA: 8, cableBId: ids.drop, startB: 1, count: 2 });
    expect(clash.status).toBe(409);
    expect(await prisma.fiberConnection.count({ where: { organizationId: a.id } })).toBe(12);
    const elsewhere = await post({ action: "propose", jointId: ids.fdt, cableAId: ids.bh, startA: 1, cableBId: ids.span, startB: 9, count: 1 });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.error).toContain("does not end at");
    const tooMany = await post({ action: "propose", jointId: ids.dome, cableAId: ids.span, startA: 9, cableBId: ids.drop, startB: 1, count: 6 });
    expect(tooMany.status).toBe(400); // SPAN has no F13/F14: refused before anything is written
    expect(tooMany.body.error).toContain("has no cores");
  });

  it("only administrators commission; editors can discard their proposals", async () => {
    const d = await detail(ids.dome);
    const drop = d.groups.find((g) => g.count === 4)!;
    const span = d.groups.find((g) => g.count === 8)!;
    await signInAs(a.users.NETWORK_PLANNER);
    expect((await post({ action: "commission", ids: span.ids })).status).toBe(403);
    expect((await post({ action: "discard", ids: drop.ids })).body.count).toBe(4);
    await signInAs(a.users.ORG_ADMIN);
    expect((await post({ action: "commission", ids: span.ids })).body.count).toBe(8);
    expect(await prisma.fiberConnection.count({ where: { organizationId: a.id, status: "COMMISSIONED" } })).toBe(8);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "SPLICE_COMMISSIONED" } })).toBe(8);
    // Discarded cores are free again.
    expect((await post({ action: "propose", jointId: ids.dome, cableAId: ids.bh, startA: 9, cableBId: ids.drop, startB: 1, count: 4 })).body.created).toBe(4);
  });

  it("is scoped to the organization", async () => {
    const b = await createOrg("Splicing other");
    await signInAs(b.users.ORG_ADMIN);
    expect((await GET(request(`/api/splicing?jointId=${ids.dome}`)))!.status).toBe(404);
    expect((await post({ action: "propose", jointId: ids.dome, cableAId: ids.bh, startA: 1, cableBId: ids.span, startB: 1, count: 1 })).status).toBe(404);
  });
});
