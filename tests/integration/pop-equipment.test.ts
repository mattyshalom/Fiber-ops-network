import { beforeAll, describe, expect, it } from "vitest";
import { GET, POST } from "@/app/api/pops/[id]/equipment/route";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** Equipment at a POP: create, pick an existing asset to link (no typed IDs), move between POPs, unlink. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const point = { type: "Point", coordinates: [3.3, 6.6] };
const pop = (code: string) => prisma.asset.create({ data: { organizationId: a.id, code, name: code, type: "POP", geometry: point } });
const post = async (popId: string, body: Record<string, unknown>) => readJson<{ id?: string; error?: string }>(await POST(request(`/api/pops/${popId}/equipment`, { body }), params({ id: popId })));
const get = async (popId: string, qs = "") => readJson<{ equipment?: Array<{ id: string; code: string }>; candidates?: Array<{ id: string; code: string; linkedPopCode: string | null }> }>(await GET(request(`/api/pops/${popId}/equipment${qs}`), params({ id: popId })));

beforeAll(async () => {
  a = await createOrg("POP equipment");
  ids.popA = (await pop(`POPA-${a.tag}`)).id;
  ids.popB = (await pop(`POPB-${a.tag}`)).id;
  ids.loose = (await prisma.asset.create({ data: { organizationId: a.id, code: `SW-${a.tag}`, name: "Spare switch", type: "TERMINAL", geometry: point } })).id;
});

describe("POP equipment", () => {
  it("creates an OLT already linked to the POP", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const r = await post(ids.popA, { code: `OLT-${a.tag}`, name: "VSOL OLT", equipmentType: "OLT", type: "OLT" });
    expect(r.status).toBe(201);
    ids.olt = r.body.id!;
    expect(((await prisma.asset.findUniqueOrThrow({ where: { id: ids.olt } })).properties as Record<string, unknown>).equipmentType).toBe("OLT");
    expect((await get(ids.popA)).body.equipment!.map((e) => e.id)).toEqual([ids.olt]);
    const dup = await post(ids.popA, { code: `OLT-${a.tag}`, name: "Again", equipmentType: "OLT" });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toContain("Link existing asset");
  });

  it("offers existing assets to pick (not POPs, not those already here), searchable, saying where they are now", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const all = (await get(ids.popB, "?candidates=1")).body.candidates!;
    const codes = all.map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining([`SW-${a.tag}`, `OLT-${a.tag}`]));
    expect(codes.some((c) => c.startsWith("POP"))).toBe(false);
    expect(all.find((c) => c.id === ids.olt)!.linkedPopCode).toBe(`POPA-${a.tag}`);
    expect((await get(ids.popA, "?candidates=1")).body.candidates!.some((c) => c.id === ids.olt)).toBe(false);
    expect((await get(ids.popB, "?candidates=1&q=spare")).body.candidates!.map((c) => c.id)).toEqual([ids.loose]);
  });

  it("links a picked asset, moves equipment between POPs, and unlinks it", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await post(ids.popB, { action: "link", assetId: ids.loose })).status).toBe(200);
    expect((await post(ids.popB, { action: "link", assetId: ids.olt })).status).toBe(200); // moved from POP A
    expect((await get(ids.popA)).body.equipment).toEqual([]);
    expect((await get(ids.popB)).body.equipment!.map((e) => e.id).sort()).toEqual([ids.loose, ids.olt].sort());
    expect((await post(ids.popB, { action: "link", assetId: ids.popA })).status).toBe(400); // a POP is not equipment
    expect((await post(ids.popA, { action: "unlink", assetId: ids.loose })).status).toBe(409); // not at POP A
    expect((await post(ids.popB, { action: "unlink", assetId: ids.loose })).status).toBe(200);
    const props = (await prisma.asset.findUniqueOrThrow({ where: { id: ids.loose } })).properties as Record<string, unknown>;
    expect(props.popId).toBeUndefined();
    expect((await get(ids.popB)).body.equipment!.map((e) => e.id)).toEqual([ids.olt]);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, entityId: ids.popB, action: "POP_PROFILE_UPDATED" } })).toBe(3);
  });

  it("only POP managers change equipment; other organizations see nothing", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await post(ids.popB, { action: "unlink", assetId: ids.olt })).status).toBe(403);
    const b = await createOrg("POP equipment other");
    await signInAs(b.users.ORG_ADMIN);
    expect((await get(ids.popB, "?candidates=1")).status).toBe(404);
    expect((await post(ids.popB, { action: "link", assetId: ids.olt })).status).toBe(404);
  });
});
