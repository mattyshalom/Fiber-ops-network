import { beforeAll, describe, expect, it } from "vitest";
import { GET as listJobs, POST as newJob } from "@/app/api/jobs/route";
import { GET as getJob, PATCH as patchJob } from "@/app/api/jobs/[id]/route";
import { POST as complete } from "@/app/api/jobs/[id]/complete/route";
import { POST as addPhoto } from "@/app/api/jobs/[id]/photos/route";
import { GET as getPhoto } from "@/app/api/jobs/photos/[photoId]/route";
import { GET as getSignature } from "@/app/api/jobs/[id]/signature/route";
import { act } from "@/lib/billing/requests";
import { pointOf } from "@/lib/jobs/service";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** T10: technician jobs — dispatch, on the way / on site, photos, materials from the van, ONU swap, sign-off. */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
// A 1x1 PNG (valid magic bytes and IHDR).
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4f20000000049454e44ae426082", "hex");
const body = (b: unknown, method = "POST") => request("/x", { method, body: b });
type ListBody = { me: { canDispatch: boolean }; jobs: Array<{ id: string; kind: string; status: string; title: string; assignedTo: { id: string } | null }> };

beforeAll(async () => {
  a = await createOrg("Field jobs");
  const other = await prisma.user.create({ data: { organizationId: a.id, email: `eng2-${a.tag}@it.invalid`, displayName: "Second Engineer", role: "ENGINEER", passwordHash: "x" } });
  const customer = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `FJ-${a.tag}`, name: "Ada Obi", phone: "08031234567", address: "12 Fibre Close", latitude: 7.38, longitude: 3.94 } });
  const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", managementIp: "10.253.4.2" } });
  const ont = await prisma.nmsOnt.create({ data: { organizationId: a.id, deviceId: olt.id, ponIfIndex: 1, ontId: 3, serial: "VSOL0000OLD1", status: "OFFLINE", customerId: customer.id } });
  const req = await prisma.serviceRequest.create({ data: { organizationId: a.id, name: "Ada Obi", phone: "08031234567", address: "12 Fibre Close", stage: "DONE", customerId: customer.id, ontSerial: "VSOL0000OLD1" } });
  const onu = await prisma.inventoryItem.create({ data: { organizationId: a.id, sku: `ONU-${a.tag}`, name: "VSOL ONU", category: "ONU", unit: "pcs", serialized: true } });
  const cable = await prisma.inventoryItem.create({ data: { organizationId: a.id, sku: `DROP-${a.tag}`, name: "Drop cable", category: "Cable", unit: "m" } });
  const van = await prisma.inventoryLocation.create({ data: { organizationId: a.id, code: `VAN-${a.tag}`, name: "Van 1", type: "FIELD_STORE", assignedUserId: a.users.ENGINEER.id } });
  await prisma.inventoryBalance.createMany({ data: [{ organizationId: a.id, itemId: cable.id, locationId: van.id, quantity: 100 }, { organizationId: a.id, itemId: onu.id, locationId: van.id, quantity: 1 }] });
  await prisma.inventorySerialBalance.createMany({ data: [{ organizationId: a.id, itemId: onu.id, serialNumber: "VSOL0000NEW1", locationId: van.id }, { organizationId: a.id, itemId: onu.id, serialNumber: "VSOL0000OLD1", locationId: null }] });
  Object.assign(ids, { other: other.id, customer: customer.id, ont: ont.id, req: req.id.toString(), onu: onu.id, cable: cable.id, van: van.id });
});

describe("dispatch", () => {
  it("dispatchers create jobs; technicians cannot", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await newJob(body({ kind: "MAINTENANCE", title: "Check UPS" })))!.status).toBe(403);
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ id: string }>(await newJob(body({ kind: "ONU_REPLACEMENT", customerId: ids.customer, assignedToId: a.users.ENGINEER.id, scheduledAt: new Date(Date.now() + 3_600_000).toISOString(), details: "ONU dead after storm" })));
    expect(r.status).toBe(201);
    ids.job = r.body.id;
    const job = await prisma.fieldJob.findUniqueOrThrow({ where: { id: BigInt(ids.job) } });
    expect(job).toMatchObject({ kind: "ONU_REPLACEMENT", status: "ASSIGNED", ontId: ids.ont, oldSerial: "VSOL0000OLD1", address: "12 Fibre Close", latitude: 7.38, title: `Replace ONU: FJ-${a.tag} Ada Obi` });
    expect((await newJob(body({ kind: "MAINTENANCE", title: "x", assignedToId: a.users.ACCOUNTS.id })))!.status).toBe(400);
  });

  it("a technician sees only their own jobs", async () => {
    await signInAs(a.users.ENGINEER);
    const mine = await readJson<ListBody>(await listJobs(request("/api/jobs?scope=all")));
    expect(mine.body.me.canDispatch).toBe(false);
    expect(mine.body.jobs.map((j) => j.id)).toEqual([ids.job]);
    await signInAs({ ...a.users.ENGINEER, id: ids.other, email: `eng2-${a.tag}@it.invalid` });
    expect((await readJson<ListBody>(await listJobs(request("/api/jobs")))).body.jobs).toEqual([]);
    expect((await getJob(request("/x"), params({ id: ids.job })))!.status).toBe(404);
  });
});

describe("on the job", () => {
  it("on my way → on site; the van's stock is offered", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await patchJob(body({ status: "ON_SITE" }, "PATCH"), params({ id: ids.job })))!.status).toBe(200);
    expect((await patchJob(body({ status: "EN_ROUTE" }, "PATCH"), params({ id: ids.job })))!.status).toBe(200);
    expect((await patchJob(body({ status: "ON_SITE" }, "PATCH"), params({ id: ids.job })))!.status).toBe(200);
    expect((await patchJob(body({ status: "DONE" }, "PATCH"), params({ id: ids.job })))!.status).toBe(400);
    const d = await readJson<{ status: string; arrivedAt: string; van: { stock: Array<{ name: string; available: number; serials: string[] }> } }>(await getJob(request("/x"), params({ id: ids.job })));
    expect(d.body.status).toBe("ON_SITE");
    expect(d.body.van.stock).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Drop cable", available: 100 }), expect.objectContaining({ name: "VSOL ONU", serials: ["VSOL0000NEW1"] })]));
  });

  it("photos: images only, seen by the technician and dispatchers", async () => {
    const form = new FormData(); form.append("file", new Blob([new Uint8Array(PNG)], { type: "image/png" }), "before.png"); form.append("caption", "Burnt ONU");
    const r = await readJson<{ id: string }>(await addPhoto(new Request("http://localhost/x", { method: "POST", body: form }), params({ id: ids.job })));
    expect(r.status).toBe(201);
    ids.photo = r.body.id;
    const bad = new FormData(); bad.append("file", new Blob([new Uint8Array(Buffer.from("not an image"))], { type: "image/png" }), "x.png");
    expect((await addPhoto(new Request("http://localhost/x", { method: "POST", body: bad }), params({ id: ids.job })))!.status).toBe(415);
    await signInAs({ ...a.users.ENGINEER, id: ids.other, email: `eng2-${a.tag}@it.invalid` });
    expect((await getPhoto(request("/x"), params({ photoId: ids.photo })))!.status).toBe(404);
    await signInAs(a.users.FIELD_SUPERVISOR);
    const photo = await getPhoto(request("/x"), params({ photoId: ids.photo }));
    expect(photo!.headers.get("content-type")).toBe("image/png");
  });

  it("finishing an ONU swap: materials leave the van, the old ONU comes back as faulty, the customer's ONU serial changes, the customer signs", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await complete(body({ outcome: "Replaced", materials: [{ itemId: ids.cable, quantity: 500 }], newSerial: "VSOL0000NEW1" }), params({ id: ids.job })))!.status).toBe(409); // not enough cable
    expect((await complete(body({ outcome: "Replaced", newSerial: "VSOL0000NEW1", signature: `data:image/png;base64,${PNG.toString("base64")}` }), params({ id: ids.job })))!.status).toBe(400); // signer's name missing
    const r = await readJson<{ used: string[]; returned: boolean; next: string }>(await complete(body({
      outcome: "ONU burnt by surge; replaced, light −19.6 dBm, customer online.", materials: [{ itemId: ids.cable, quantity: 25 }], newSerial: "vsol0000new1",
      signedByName: "Ada Obi", signature: `data:image/png;base64,${PNG.toString("base64")}` }), params({ id: ids.job })));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ used: ["Drop cable", "VSOL ONU"], returned: true, next: expect.stringMatching(/Register the new ONU/) });
    expect(await prisma.fieldJob.findUniqueOrThrow({ where: { id: BigInt(ids.job) } })).toMatchObject({ status: "DONE", newSerial: "VSOL0000NEW1", oldSerial: "VSOL0000OLD1", signedByName: "Ada Obi" });
    expect((await prisma.inventoryBalance.findUniqueOrThrow({ where: { itemId_locationId: { itemId: ids.cable, locationId: ids.van } } })).quantity.toNumber()).toBe(75);
    const serials = await prisma.inventorySerialBalance.findMany({ where: { itemId: ids.onu }, orderBy: { serialNumber: "asc" }, select: { serialNumber: true, locationId: true } });
    expect(serials).toEqual([{ serialNumber: "VSOL0000NEW1", locationId: null }, { serialNumber: "VSOL0000OLD1", locationId: ids.van }]);
    expect((await prisma.inventoryMovement.findMany({ where: { fieldJobId: BigInt(ids.job) }, select: { type: true } })).map((m) => m.type).sort()).toEqual(["ISSUE", "ISSUE", "RETURN"]);
    expect((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: BigInt(ids.req) } })).ontSerial).toBe("VSOL0000NEW1");
    expect((await getSignature(request("/x"), params({ id: ids.job })))!.headers.get("content-type")).toBe("image/png");
    expect((await complete(body({ outcome: "again" }), params({ id: ids.job })))!.status).toBe(409);
  });
});

describe("surveys and installations follow the connection request", () => {
  it("assigning a surveyor makes a job; the survey result closes it; assigning an installer makes the next", async () => {
    const r = await prisma.serviceRequest.create({ data: { organizationId: a.id, name: "Bayo", phone: "08030000001", address: "7 Survey Lane", latitude: 7.4, longitude: 3.9 } });
    const admin = { id: a.users.ORG_ADMIN.id, organizationId: a.id, role: "ORG_ADMIN" };
    await act(admin, r.id, { action: "assign", surveyorId: a.users.ENGINEER.id, surveyAt: new Date(Date.now() + 86_400_000).toISOString() });
    const survey = await prisma.fieldJob.findUniqueOrThrow({ where: { serviceRequestId_kind: { serviceRequestId: r.id, kind: "SURVEY" } } });
    expect(survey).toMatchObject({ status: "ASSIGNED", assignedToId: a.users.ENGINEER.id, address: "7 Survey Lane", title: "Survey: Bayo" });
    await act({ id: a.users.ENGINEER.id, organizationId: a.id, role: "ENGINEER" }, r.id, { action: "survey", result: "FEASIBLE", notes: "Pole nearby" });
    expect((await prisma.fieldJob.findUniqueOrThrow({ where: { id: survey.id } })).status).toBe("DONE");
    await act(admin, r.id, { action: "assign", installerId: ids.other, unpaidReason: "test" });
    expect(await prisma.fieldJob.findUniqueOrThrow({ where: { serviceRequestId_kind: { serviceRequestId: r.id, kind: "INSTALL" } } })).toMatchObject({ status: "ASSIGNED", assignedToId: ids.other });
    // Dispatchers change these on the request, not on the job.
    await signInAs(a.users.NOC_ENGINEER);
    const install = await prisma.fieldJob.findUniqueOrThrow({ where: { serviceRequestId_kind: { serviceRequestId: r.id, kind: "INSTALL" } } });
    expect((await patchJob(body({ assignedToId: a.users.ENGINEER.id }, "PATCH"), params({ id: install.id.toString() })))!.status).toBe(409);
  });
});

describe("map links", () => {
  it("a point or a line's first point", () => {
    expect(pointOf({ type: "Point", coordinates: [3.9, 7.4] })).toEqual([3.9, 7.4]);
    expect(pointOf({ type: "LineString", coordinates: [[3.1, 7.1], [3.2, 7.2]] })).toEqual([3.1, 7.1]);
    expect(pointOf({ type: "Polygon", coordinates: [] })).toBeNull();
    expect(pointOf(null)).toBeNull();
  });
});
