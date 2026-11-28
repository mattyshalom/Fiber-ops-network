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

describe("routing a core through several joints (A ─ C ─ E ─ F, branch at C)", () => {
  const r = {} as Record<string, string>;
  const Q = { A: [3.40, 6.70], C: [3.402, 6.701], E: [3.404, 6.702], F: [3.406, 6.703], B: [3.402, 6.705] } as const;
  beforeAll(async () => {
    await signInAs(a.users.ORG_ADMIN);
    const t = a.tag;
    for (const k of ["A", "C", "E", "F", "B"] as const) r[k] = await add({ code: `R${k}-${t}`, name: `Box ${k}`, type: k === "A" ? "FDT" : "CLOSURE", geometry: pt(Q[k]) });
    r.ac = await add({ code: `RAC-${t}`, name: "A-C", type: "CABLE", strandCount: 12, geometry: ln(Q.A, Q.C) });
    r.ce = await add({ code: `RCE-${t}`, name: "C-E", type: "CABLE", strandCount: 12, geometry: ln(Q.C, Q.E) });
    r.ef = await add({ code: `REF-${t}`, name: "E-F", type: "CABLE", strandCount: 12, geometry: ln(Q.E, Q.F) });
    r.cb = await add({ code: `RCB-${t}`, name: "C branch", type: "CABLE", strandCount: 4, geometry: ln(Q.C, Q.B) });
    // A branch already uses core 5 of C-E at C.
    await post({ action: "propose", jointId: r.C, cableAId: r.ce, startA: 5, cableBId: r.cb, startB: 1, count: 1 });
  });
  type Plan = { options: Array<{ ok: boolean; splices: number; hops: Array<{ code: string; core: number; problem: string | null }> }> };
  const plan = async (body: Record<string, unknown>) => readJson<Plan & { error?: string }>(await POST(request("/api/splicing", { body: { action: "plan-route", ...body } })));

  it("keeps the same core through every joint and proposes all the splices at once", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const p = await plan({ fromBoxId: r.A, toBoxId: r.F, cableId: r.ac, core: 4 });
    expect(p.status).toBe(200);
    expect(p.body.options[0].hops.map((h) => `${h.code.split("-")[0]}:${h.core}`)).toEqual(["RAC:4", "RCE:4", "REF:4"]);
    expect(p.body.options[0].splices).toBe(2);
    const made = await post({ action: "propose-route", fromBoxId: r.A, toBoxId: r.F, cableId: r.ac, core: 4, cores: [4, 4, 4], pathIndex: 0 });
    expect(made.status).toBe(201);
    expect(made.body.created).toBe(2);
  });

  it("moves to a free core where the same one is taken, and refuses a taken core you choose", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const p = await plan({ fromBoxId: r.A, toBoxId: r.F, cableId: r.ac, core: 5 });
    // C-E core 5 is the branch at C, so the route switches to the lowest core free at both ends (1).
    expect(p.body.options[0].hops.map((h) => h.core)).toEqual([5, 1, 1]);
    expect(p.body.options[0].ok).toBe(true);
    const forced = await plan({ fromBoxId: r.A, toBoxId: r.F, cableId: r.ac, core: 5, cores: [5, 5, 5], pathIndex: 0 });
    expect(forced.body.options[0].ok).toBe(false);
    expect(forced.body.options[0].hops[1].problem).toContain("F05 is proposed");
    expect((await post({ action: "propose-route", fromBoxId: r.A, toBoxId: r.F, cableId: r.ac, core: 5, cores: [5, 5, 5], pathIndex: 0 })).status).toBe(409);
  });

  it("can end on the input of a splitter at the destination (feeding it)", async () => {
    const input = await prisma.fiberEndpoint.findFirstOrThrow({ where: { end: "B", strand: { cableId: r.ef, number: 7 } } });
    await prisma.opticalSplitter.create({ data: { organizationId: a.id, boxId: r.F, name: `SPL-F-${a.tag}`, ratio: 8, status: "COMMISSIONED", inputEndpointId: input.id } });
    await signInAs(a.users.NETWORK_PLANNER);
    const p = await plan({ fromBoxId: r.A, toBoxId: r.F, cableId: r.ac, core: 7, cores: [7, 7, 7], pathIndex: 0 });
    expect(p.body.options[0].ok).toBe(true);
    // In the middle of a route a splitter input is still taken.
    const mid = await plan({ fromBoxId: r.A, toBoxId: r.E, cableId: r.ac, core: 7, cores: [7, 7], pathIndex: 0 });
    expect(mid.body.options[0].ok).toBe(true);
  });

  it("shows where each core of a cable goes", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const map = await readJson<{ cores: Array<{ number: number; used: boolean; towardsA: string[]; towardsB: string[] }> }>(await GET(request(`/api/splicing?cableId=${r.ce}`)));
    const four = map.body.cores.find((c) => c.number === 4)!;
    expect(four.used).toBe(true);
    expect(four.towardsA.join(" ")).toContain(`RAC-${a.tag} F04`);
    expect(four.towardsB.join(" ")).toContain(`REF-${a.tag} F04`);
    expect(map.body.cores.find((c) => c.number === 5)!.towardsA.join(" ")).toContain(`RCB-${a.tag} F01`);
    expect(map.body.cores.find((c) => c.number === 6)!.used).toBe(false);
  });
});
