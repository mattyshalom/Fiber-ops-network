import { beforeAll, describe, expect, it } from "vitest";
import { GET as alarmImpact } from "@/app/api/nms/alarms/[id]/impact/route";
import { POST as openIncident } from "@/app/api/incidents/route";
import { GET as portFibre } from "@/app/api/nms/interfaces/[id]/fibre/route";
import { PATCH as patchInterface } from "@/app/api/nms/interfaces/[id]/route";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * Fibre correlation (docs/p7-nms.md §25).
 *
 *   PoP ─FEED─ closure ═splice═ DIST ─ FAT [1:4 splitter] ─ out 1 → DROP → customer Ada
 *                                              └ out 2 (customer Bayo on the output)
 *   FAT port 1 (customer Chi) is fed by DIST.          SPARE: PoP ─ closure, not spliced.
 *   core-1 at the PoP: sfp1 lights FEED, sfp2 lights SPARE, ether5 serves customer Dupe directly.
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;

async function asset(organizationId: string, code: string, type: string) {
  const geometry = type === "CABLE" ? { type: "LineString", coordinates: [[3.6, 6.7], [3.61, 6.71]] } : { type: "Point", coordinates: [3.6, 6.7] };
  return prisma.asset.create({ data: { organizationId, code, name: `${code} name`, type, status: "INSTALLED", geometry } });
}
async function strand(organizationId: string, cableCode: string, endA: string | null, endB: string | null, customerB?: string) {
  const cable = await asset(organizationId, cableCode, "CABLE");
  const s = await prisma.fiberStrand.create({ data: { organizationId, cableId: cable.id, number: 1 } });
  const ea = await prisma.fiberEndpoint.create({ data: { organizationId, strandId: s.id, end: "A", assetId: endA } });
  const eb = await prisma.fiberEndpoint.create({ data: { organizationId, strandId: s.id, end: "B", assetId: endB, customerId: customerB ?? null } });
  return { cable, strand: s, a: ea, b: eb };
}

beforeAll(async () => {
  a = await createOrg("Fibre A");
  b = await createOrg("Fibre B");
  const o = a.id; const t = a.tag;
  const pop = await asset(o, `POP-${t}`, "POP");
  const closure = await asset(o, `CL-${t}`, "CLOSURE");
  const fat = await asset(o, `FAT-${t}`, "TERMINAL");
  const [ada, bayo, chi, dupe] = await Promise.all(["Ada", "Bayo", "Chi", "Dupe"].map((name, i) => prisma.customer.create({ data: { organizationId: o, accountRef: `TN-${i}-${t}`, name } })));
  const feed = await strand(o, `FEED-${t}`, pop.id, closure.id);
  const spare = await strand(o, `SPARE-${t}`, pop.id, closure.id);
  const dist = await strand(o, `DIST-${t}`, closure.id, fat.id);
  const drop = await strand(o, `DROP-${t}`, fat.id, null, ada.id);
  const out2 = await strand(o, `OUT2-${t}`, fat.id, null);
  await prisma.fiberConnection.create({ data: { organizationId: o, endpointAId: feed.b.id, endpointBId: dist.a.id, assetId: closure.id, status: "COMMISSIONED" } });
  const splitter = await prisma.opticalSplitter.create({ data: { organizationId: o, boxId: fat.id, name: "SPL-1", ratio: 4, status: "COMMISSIONED", inputEndpointId: dist.b.id } });
  await prisma.splitterOutput.createMany({ data: [
    { organizationId: o, splitterId: splitter.id, number: 1, endpointId: drop.a.id },
    { organizationId: o, splitterId: splitter.id, number: 2, endpointId: out2.a.id, customerId: bayo.id },
  ] });
  await prisma.fatPort.create({ data: { organizationId: o, fatId: fat.id, number: 1, customerId: chi.id, strandId: dist.strand.id } });
  await prisma.region.create({ data: { organizationId: o, name: `Lagos ${t}` } });

  const device = await prisma.nmsDevice.create({ data: { organizationId: o, name: "core-1", kind: "ROUTER", managementIp: "10.46.0.1", siteAssetId: pop.id } });
  const [sfp1, sfp2, ether5] = await Promise.all([
    prisma.nmsInterface.create({ data: { organizationId: o, deviceId: device.id, ifIndex: 1, name: "sfp1", adminStatus: "up", operStatus: "down" } }),
    prisma.nmsInterface.create({ data: { organizationId: o, deviceId: device.id, ifIndex: 2, name: "sfp2", adminStatus: "up", operStatus: "up" } }),
    prisma.nmsInterface.create({ data: { organizationId: o, deviceId: device.id, ifIndex: 5, name: "ether5", adminStatus: "up", operStatus: "up", customerId: dupe.id } }),
  ]);
  const portDown = await prisma.nmsAlarm.create({ data: { organizationId: o, deviceId: device.id, interfaceId: sfp1.id, type: "INTERFACE_DOWN", severity: "MAJOR", title: "sfp1 on core-1 is down" } });
  const deviceDown = await prisma.nmsAlarm.create({ data: { organizationId: o, deviceId: device.id, type: "DEVICE_DOWN", severity: "CRITICAL", title: "core-1 is down" } });
  const cpu = await prisma.nmsAlarm.create({ data: { organizationId: o, deviceId: device.id, type: "HIGH_CPU", severity: "MINOR", title: "CPU high" } });
  Object.assign(ids, { pop: pop.id, closure: closure.id, fat: fat.id, feedPop: feed.a.id, sparePop: spare.a.id, distAtClosure: dist.a.id, sfp1: sfp1.id, sfp2: sfp2.id, ether5: ether5.id,
    portDown: portDown.id, deviceDown: deviceDown.id, cpu: cpu.id, ada: ada.id, bayo: bayo.id, chi: chi.id, dupe: dupe.id });
});

const link = (port: string, fiberEndpointId: string | null) => patchInterface(request("/x", { method: "PATCH", body: { fiberEndpointId } }), params({ id: port }));
type Impact = { customers: Array<{ id: string; name: string; via: string }>; boxes: Array<{ id: string }>; stops: Array<{ label: string }>; links: Array<{ strand: string; farEnd: string | null }>; unlinkedPorts: number };

describe("linking a port to the fibre it lights", () => {
  it("NOC staff link a port to a strand end at its PoP, once, audited", async () => {
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await link(ids.sfp1, ids.feedPop))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    expect((await link(ids.sfp1, ids.distAtClosure))!.status).toBe(400); // not at a PoP
    expect((await readJson<{ fiberEndpointId: string }>(await link(ids.sfp1, ids.feedPop))).body.fiberEndpointId).toBe(ids.feedPop);
    const taken = await readJson<{ error: string }>(await link(ids.sfp2, ids.feedPop));
    expect(taken.status).toBe(409);
    expect(taken.body.error).toMatch(/already linked to core-1 · sfp1/);
    expect((await link(ids.sfp2, ids.sparePop))!.status).toBe(200);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "NMS_PORT_FIBRE_LINKED" } })).toBe(2);
  });

  it("shows what the port feeds, and the strands it can be linked to", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = await readJson<{ link: { strand: string; farEnd: string }; impact: Impact; candidates: Array<{ id: string; linkedTo: string | null }> }>(await portFibre(request("/x"), params({ id: ids.sfp1 })));
    expect(res.status).toBe(200);
    expect(res.body.link).toMatchObject({ strand: `FEED-${a.tag} · F01`, farEnd: `CL-${a.tag} name (CL-${a.tag})` });
    expect(res.body.impact.customers.map((c) => c.name)).toEqual(["Ada", "Bayo", "Chi"]);
    expect(res.body.impact.customers.find((c) => c.name === "Bayo")!.via).toBe(`SPL-1 output 2 at FAT-${a.tag} name`);
    expect(res.body.impact.boxes.map((x) => x.id)).toEqual([ids.closure, ids.fat]);
    expect(res.body.candidates.map((c) => c.linkedTo)).toEqual(["core-1 · sfp1", "core-1 · sfp2"]);
    // The spare strand reaches the closure and stops: said, not guessed.
    const spare = await readJson<{ impact: Impact }>(await portFibre(request("/x"), params({ id: ids.sfp2 })));
    expect(spare.body.impact.customers).toEqual([]);
    expect(spare.body.impact.stops.map((s) => s.label)).toEqual([`CL-${a.tag} name (CL-${a.tag})`]);
    // Viewers see the impact but get no link choices.
    await signInAs(a.users.ENGINEER);
    expect((await readJson<{ candidates: unknown }>(await portFibre(request("/x"), params({ id: ids.sfp1 })))).body.candidates).toBeNull();
  });
});

describe("alarm impact and incidents", () => {
  it("a port-down alarm names the customers behind the port and drafts an incident", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const res = await readJson<{ scope: string; impact: Impact; incident: { canOpen: boolean; draft: Record<string, unknown> & { customerIds: string[] } } }>(await alarmImpact(request("/x"), params({ id: ids.portDown })));
    expect(res.body.scope).toBe("PORT");
    expect(res.body.impact.customers).toHaveLength(3);
    expect(res.body.incident.canOpen).toBe(true);
    expect(res.body.incident.draft).toMatchObject({ assetId: ids.closure, servingPopId: ids.pop, regionId: null, category: "SERVICE_OUTAGE", severity: "MEDIUM", title: "sfp1 on core-1 is down — 3 customers affected" });
    expect(res.body.incident.draft.description).toMatch(/sfp1 lights FEED-.* · F01 towards CL-/);
    expect(new Set(res.body.incident.draft.customerIds)).toEqual(new Set([ids.ada, ids.bayo, ids.chi]));

    // The draft goes straight into the incident form.
    const region = await prisma.region.findFirstOrThrow({ where: { organizationId: a.id } });
    const created = await readJson<{ id: string; customers: unknown[] }>(await openIncident(request("/api/incidents", { method: "POST", body: { ...res.body.incident.draft, regionId: region.id } })));
    expect(created.status).toBe(201);
    expect(created.body.customers).toHaveLength(3);
  });

  it("a device-down alarm adds up every linked port and directly linked customers", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = await readJson<{ scope: string; impact: Impact; incident: { canOpen: boolean; reason: string; draft: { category: string } } }>(await alarmImpact(request("/x"), params({ id: ids.deviceDown })));
    expect(res.body.scope).toBe("DEVICE");
    expect(res.body.impact.customers.map((c) => c.name)).toEqual(["Ada", "Bayo", "Chi", "Dupe"]);
    expect(res.body.impact.customers.find((c) => c.name === "Dupe")!.via).toBe("Linked to port ether5");
    expect(res.body.impact.stops).toHaveLength(1);
    expect(res.body.incident.draft.category).toBe("EQUIPMENT_FAILURE");
    // NOC engineers see the impact; opening the incident is for Customer Support and administrators.
    expect(res.body.incident).toMatchObject({ canOpen: false, reason: "Only Customer Support or an administrator can open incidents." });
  });

  it("has no fibre impact for other alarms, and nothing across organizations", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await alarmImpact(request("/x"), params({ id: ids.cpu })))!.status).toBe(400);
    await signInAs(b.users.ORG_ADMIN);
    expect((await alarmImpact(request("/x"), params({ id: ids.portDown })))!.status).toBe(404);
    expect((await portFibre(request("/x"), params({ id: ids.sfp1 })))!.status).toBe(404);
    expect((await link(ids.sfp1, null))!.status).toBe(404);
  });
});

describe("a PON port linked at the PoP's ODF", () => {
  it("offers and accepts strand ends on equipment placed in the PoP (the ODF), and traces from there", async () => {
    const o = a.id; const t = a.tag;
    const pop = await asset(o, `POP2-${t}`, "POP");
    const odf = await prisma.asset.create({ data: { organizationId: o, code: `ODF2-${t}`, name: "ODF", type: "ODF", status: "INSTALLED", geometry: { type: "Point", coordinates: [3.6, 6.7] }, properties: { popId: pop.id, pop: { parentPopId: pop.id }, equipmentType: "ODF" } } });
    const fat = await asset(o, `FAT2-${t}`, "FAT");
    const cus = await prisma.customer.create({ data: { organizationId: o, accountRef: `ODF-${t}`, name: "Efe" } });
    const feeder = await strand(o, `FDR2-${t}`, odf.id, fat.id);
    await prisma.fatPort.create({ data: { organizationId: o, fatId: fat.id, number: 1, customerId: cus.id, strandId: feeder.strand.id } });
    const olt = await prisma.nmsDevice.create({ data: { organizationId: o, name: "olt-2", kind: "OLT", managementIp: "10.46.0.9", siteAssetId: pop.id } });
    const pon = await prisma.nmsInterface.create({ data: { organizationId: o, deviceId: olt.id, ifIndex: 1, name: "gpon0/1", adminStatus: "up", operStatus: "up" } });

    await signInAs(a.users.NOC_ENGINEER);
    const fibre = await readJson<{ candidates: Array<{ id: string; strand: string }> }>(await portFibre(request(`/api/nms/interfaces/${pon.id}/fibre`), params({ id: pon.id })));
    expect(fibre.status).toBe(200);
    const offered = fibre.body.candidates.find((c) => c.id === feeder.a.id);
    expect(offered?.strand).toContain(`(ODF2-${t})`);
    expect((await patchInterface(request(`/api/nms/interfaces/${pon.id}`, { method: "PATCH", body: { fiberEndpointId: feeder.a.id } }), params({ id: pon.id })))!.status).toBe(200);
    const after = await readJson<{ impact?: { customers: Array<{ name: string }> } }>(await portFibre(request(`/api/nms/interfaces/${pon.id}/fibre`), params({ id: pon.id })));
    expect(after.body.impact?.customers.map((c) => c.name)).toEqual(["Efe"]);
  });
});
