import { beforeAll, describe, expect, it } from "vitest";
import { PATCH as patchJob } from "@/app/api/jobs/[id]/route";
import { POST as complete } from "@/app/api/jobs/[id]/complete/route";
import { POST as addPhoto } from "@/app/api/jobs/[id]/photos/route";
import { makeAction, requestFor, type NewAction } from "@/lib/jobs/field-queue";
import { actionTime, forgetOldSyncs } from "@/lib/jobs/offline";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, signInAs } from "./helpers";

/**
 * Offline job lists (2026-12-01): actions queued on a phone with no signal, sent later — possibly
 * twice when an answer is lost. Requests are built exactly as the phone builds them (requestFor).
 */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4f20000000049454e44ae426082", "hex");
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

/** What the phone sends for an action made `ago` minutes earlier (the same id each time it is resent). */
function phone(n: NewAction, ago: number, id?: string) {
  const action = makeAction(n, a.users.ENGINEER.id, 1, minutesAgo(ago), id);
  const { url, init } = requestFor(action);
  return { action, request: () => new Request(`http://integration.test${url}`, init) };
}

beforeAll(async () => {
  a = await createOrg("Offline jobs");
  const cable = await prisma.inventoryItem.create({ data: { organizationId: a.id, sku: `DROP-${a.tag}`, name: "Drop cable", category: "Cable", unit: "m" } });
  const van = await prisma.inventoryLocation.create({ data: { organizationId: a.id, code: `VAN-${a.tag}`, name: "Van 1", type: "FIELD_STORE", assignedUserId: a.users.ENGINEER.id } });
  await prisma.inventoryBalance.create({ data: { organizationId: a.id, itemId: cable.id, locationId: van.id, quantity: 100 } });
  const customer = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `OFF-${a.tag}`, name: "Ada Obi" } });
  const incident = await prisma.incident.create({ data: { organizationId: a.id, title: "Fibre cut", description: "Drop cable cut", category: "CABLE_DAMAGE", severity: "HIGH", customers: { create: [{ organizationId: a.id, customerId: customer.id }] } } });
  const job = await prisma.fieldJob.create({ data: { organizationId: a.id, kind: "INCIDENT", title: "Splice drop", status: "ASSIGNED", assignedToId: a.users.ENGINEER.id, incidentId: incident.id, createdAt: minutesAgo(180) } });
  Object.assign(ids, { cable: cable.id, van: van.id, job: job.id.toString(), incident: incident.id });
});

describe("actions sent later from a phone that had no signal", () => {
  it("on the way and on site keep the time they were pressed; a resend is done once", async () => {
    await signInAs(a.users.ENGINEER);
    const enRoute = phone({ kind: "MOVE", jobId: ids.job, status: "EN_ROUTE" }, 50);
    const onSite = phone({ kind: "MOVE", jobId: ids.job, status: "ON_SITE" }, 30);
    expect((await readJson(await patchJob(enRoute.request(), params({ id: ids.job }))))).toMatchObject({ status: 200, body: { ok: true } });
    expect((await readJson(await patchJob(onSite.request(), params({ id: ids.job }))))).toMatchObject({ status: 200, body: { ok: true } });
    // The answer was lost on a weak signal: the phone sends "on site" again with the same id.
    expect((await readJson(await patchJob(onSite.request(), params({ id: ids.job }))))).toMatchObject({ status: 200, body: { ok: true, repeated: true } });
    const job = await prisma.fieldJob.findUniqueOrThrow({ where: { id: BigInt(ids.job) } });
    expect(job.status).toBe("ON_SITE");
    expect(Math.abs(job.startedAt!.getTime() - new Date(enRoute.action.at).getTime())).toBeLessThan(1000);
    expect(Math.abs(job.arrivedAt!.getTime() - new Date(onSite.action.at).getTime())).toBeLessThan(1000);
    const notes = await prisma.auditEvent.findMany({ where: { entityId: ids.incident, action: "INCIDENT_FIELD_UPDATE" } });
    expect(notes).toHaveLength(2); // once each, not again for the resend
    expect(notes.every((n) => JSON.stringify(n.details).includes("sent later from a phone that was offline"))).toBe(true);
  });

  it("a photo sent twice is kept once, dated when it was taken", async () => {
    const shot = phone({ kind: "PHOTO", jobId: ids.job, photo: new Blob([PNG], { type: "image/png" }), name: "splice.png" }, 25);
    const first = await readJson<{ id: string }>(await addPhoto(shot.request(), params({ id: ids.job })));
    expect(first.status).toBe(201);
    const again = await readJson<{ id: string; repeated: boolean }>(await addPhoto(shot.request(), params({ id: ids.job })));
    expect(again).toMatchObject({ status: 200, body: { id: first.body.id, repeated: true } });
    const photos = await prisma.fieldJobPhoto.findMany({ where: { jobId: BigInt(ids.job) } });
    expect(photos).toHaveLength(1);
    expect(Math.abs(photos[0].createdAt.getTime() - new Date(shot.action.at).getTime())).toBeLessThan(1000);
  });

  it("finishing sent twice takes materials from the van once and returns the same answer", async () => {
    const done = phone({ kind: "COMPLETE", jobId: ids.job, body: { outcome: "Spliced the drop, customer online.", materials: [{ itemId: ids.cable, quantity: 30, serialNumber: null }] } }, 10);
    const first = await readJson<{ used: string[] }>(await complete(done.request(), params({ id: ids.job })));
    expect(first).toMatchObject({ status: 200, body: { used: ["Drop cable"] } });
    const again = await readJson<{ used: string[]; repeated: boolean }>(await complete(done.request(), params({ id: ids.job })));
    expect(again).toMatchObject({ status: 200, body: { used: ["Drop cable"], repeated: true } });
    const balance = await prisma.inventoryBalance.findFirstOrThrow({ where: { itemId: ids.cable, locationId: ids.van } });
    expect(balance.quantity.toNumber()).toBe(70);
    const job = await prisma.fieldJob.findUniqueOrThrow({ where: { id: BigInt(ids.job) } });
    expect(job.status).toBe("DONE");
    expect(Math.abs(job.doneAt!.getTime() - new Date(done.action.at).getTime())).toBeLessThan(1000);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: ids.job, action: "FIELD_JOB_DONE" } });
    expect(JSON.stringify(audit.details)).toContain("sent later from a phone that was offline");
  });

  it("a refused action leaves no trace, so the phone can correct it; another person cannot reuse its id", async () => {
    const job = await prisma.fieldJob.create({ data: { organizationId: a.id, kind: "MAINTENANCE", title: "Check UPS", status: "ASSIGNED", assignedToId: a.users.ENGINEER.id } });
    const id = job.id.toString();
    const tooMuch = phone({ kind: "COMPLETE", jobId: id, body: { outcome: "Done", materials: [{ itemId: ids.cable, quantity: 500, serialNumber: null }] } }, 5);
    expect((await complete(tooMuch.request(), params({ id })))!.status).toBe(409);
    expect(await prisma.fieldJobSync.count({ where: { id: tooMuch.action.id } })).toBe(0);
    // Same id, corrected: accepted.
    const fixed = phone({ kind: "COMPLETE", jobId: id, body: { outcome: "Done", materials: [] } }, 5, tooMuch.action.id);
    expect((await complete(fixed.request(), params({ id })))!.status).toBe(200);
    // The same id sent by a dispatcher for the same job: refused, nothing done.
    await signInAs(a.users.NOC_ENGINEER);
    const move = phone({ kind: "MOVE", jobId: id, status: "EN_ROUTE" }, 1, tooMuch.action.id);
    expect((await patchJob(move.request(), params({ id })))!.status).toBe(409);
  });

  it("the phone's time is kept between the job's creation and now; old records are forgotten after 30 days", async () => {
    const created = minutesAgo(60); const now = new Date();
    expect(actionTime(minutesAgo(30).toISOString(), created, now).getTime()).toBeCloseTo(minutesAgo(30).getTime(), -3);
    expect(actionTime(new Date(now.getTime() + 3_600_000).toISOString(), created, now)).toEqual(now);
    expect(actionTime(minutesAgo(600).toISOString(), created, now)).toEqual(created);
    expect([actionTime("nonsense", created, now), actionTime(undefined, created, now)]).toEqual([now, now]);
    const before = await prisma.fieldJobSync.count({ where: { organizationId: a.id } });
    expect(before).toBeGreaterThan(0);
    await prisma.fieldJobSync.updateMany({ where: { organizationId: a.id }, data: { createdAt: new Date(Date.now() - 31 * 86_400_000) } });
    expect(await forgetOldSyncs()).toBeGreaterThanOrEqual(before);
    expect(await prisma.fieldJobSync.count({ where: { organizationId: a.id } })).toBe(0);
  });
});
