import { beforeAll, describe, expect, it } from "vitest";
import { POST as createAsset } from "@/app/api/assets/route";
import { PATCH as updateAsset } from "@/app/api/assets/[id]/route";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** A cable drawn snapped onto boxes records where its strands end (only ends not yet located). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const P = { pop: [3.35, 6.66], fat: [3.352, 6.661], fat2: [3.354, 6.662], far: [3.36, 6.67] } as const;
const add = async (body: Record<string, unknown>) => readJson<{ id: string; version: number; error?: string }>(await createAsset(request("/api/assets", { body })));
const point = (c: readonly number[]) => ({ type: "Point", coordinates: [...c] });
const line = (...cs: ReadonlyArray<readonly number[]>) => ({ type: "LineString", coordinates: cs.map((c) => [...c]) });
const ends = async (cableId: string) => {
  const rows = await prisma.fiberEndpoint.findMany({ where: { strand: { cableId } }, select: { end: true, asset: { select: { code: true } } } });
  const of = (e: string) => [...new Set(rows.filter((r) => r.end === e).map((r) => r.asset?.code ?? null))];
  return { A: of("A"), B: of("B") };
};

beforeAll(async () => {
  a = await createOrg("Cable ends");
  await signInAs(a.users.ORG_ADMIN);
  ids.pop = (await add({ code: `POP-${a.tag}`, name: "PoP", type: "POP", geometry: point(P.pop) })).body.id;
  ids.odf = (await add({ code: `ODF-${a.tag}`, name: "ODF", type: "ODF", geometry: point(P.pop) })).body.id;
  ids.rack = (await add({ code: `RACK-${a.tag}`, name: "Rack", type: "TERMINAL", geometry: point(P.pop) })).body.id;
  ids.fat = (await add({ code: `FAT-${a.tag}`, name: "FAT", type: "FAT", geometry: point(P.fat) })).body.id;
  ids.fat2 = (await add({ code: `FAT2-${a.tag}`, name: "FAT 2", type: "FAT", geometry: point(P.fat2) })).body.id;
});

describe("cable ends recorded from the drawing", () => {
  it("records every strand's A end at the box under the first point (ODF preferred at a PoP) and B at the last", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const r = await add({ code: `CAB-${a.tag}`, name: "Feeder", type: "CABLE", strandCount: 4, status: "INSTALLED", geometry: line(P.pop, [3.351, 6.6605], P.fat) });
    expect(r.status).toBe(201);
    ids.cab = r.body.id;
    expect(await ends(ids.cab)).toEqual({ A: [`ODF-${a.tag}`], B: [`FAT-${a.tag}`] });
  });

  it("leaves an end unlocated when it is not on a box", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const r = await add({ code: `CAB2-${a.tag}`, name: "Spur", type: "CABLE", strandCount: 2, geometry: line(P.fat, P.far) });
    ids.cab2 = r.body.id;
    expect(await ends(ids.cab2)).toEqual({ A: [`FAT-${a.tag}`], B: [null] });
  });

  it("fills ends when the cable is redrawn onto a box, never overwriting ends recorded by hand", async () => {
    await signInAs(a.users.ORG_ADMIN);
    // Someone records strand 1's A end by hand at FAT 2.
    const s1 = await prisma.fiberStrand.findFirstOrThrow({ where: { cableId: ids.cab2, number: 1 } });
    await prisma.fiberEndpoint.updateMany({ where: { strandId: s1.id, end: "A" }, data: { assetId: ids.fat2 } });
    const version = (await prisma.asset.findUniqueOrThrow({ where: { id: ids.cab2 } })).version;
    const r = await updateAsset(request(`/api/assets/${ids.cab2}`, { method: "PATCH", body: { version, geometry: line(P.fat, P.fat2) } }), params({ id: ids.cab2 }));
    expect(r!.status).toBe(200);
    const e = await ends(ids.cab2);
    expect(e.B).toEqual([`FAT2-${a.tag}`]);
    expect(e.A.sort()).toEqual([`FAT-${a.tag}`, `FAT2-${a.tag}`].sort()); // strand 1 kept its hand-recorded FAT 2
  });

  it("does not guess when two boxes of the same kind share the spot", async () => {
    await signInAs(a.users.ORG_ADMIN);
    await add({ code: `FATX-${a.tag}`, name: "FAT twin", type: "FAT", geometry: point(P.fat2) });
    const r = await add({ code: `CAB3-${a.tag}`, name: "Twin", type: "CABLE", strandCount: 1, geometry: line(P.fat, P.fat2) });
    expect(await ends(r.body.id)).toEqual({ A: [`FAT-${a.tag}`], B: [null] });
  });
});
