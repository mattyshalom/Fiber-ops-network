import { beforeAll, describe, expect, it } from "vitest";
import { GET as list, POST as add } from "@/app/api/nms/handover/route";
import { DELETE as remove, PATCH as change } from "@/app/api/nms/handover/[id]/route";
import { GET as exportDay } from "@/app/api/nms/handover/export/route";
import { GET as wall } from "@/app/api/nms/wall/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Shift handover: done / important / delete rules / day history; wall heartbeat (docs/p12-noc.md §11). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
type Note = { id: string; body: string; important: boolean; resolvedAt: string | null; resolvedBy: string | null };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const today = () => new Date().toLocaleString("sv-SE", { timeZone: process.env.P5_TIME_ZONE || "Africa/Lagos" }).slice(0, 10);

beforeAll(async () => {
  a = await createOrg("Handover");
  await signInAs(a.users.NOC_ENGINEER);
  ids.psu = (await readJson<{ id: string }>(await add(request("/x", { body: { body: "Core-1 PSU replaced; watch temperature." } })))).body.id;
  ids.fibre = (await readJson<{ id: string }>(await add(request("/x", { body: { body: "Fibre cut at Allen Ave: team on site.", important: true } })))).body.id;
  // An old note by the NOC engineer (2 hours ago) and one by the administrator.
  ids.old = (await prisma.nmsHandoverNote.create({ data: { organizationId: a.id, authorId: a.users.NOC_ENGINEER.id, body: "Old note", createdAt: new Date(Date.now() - 2 * 3_600_000) } })).id;
  ids.admins = (await prisma.nmsHandoverNote.create({ data: { organizationId: a.id, authorId: a.users.ORG_ADMIN.id, body: "Admin note" } })).id;
});

describe("shift handover", () => {
  it("lists open notes with important ones first", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ notes: Note[]; resolvedToday: number }>(await list(request("/api/nms/handover")));
    expect(r.body.notes[0]).toMatchObject({ id: ids.fibre, important: true });
    expect(r.body.notes).toHaveLength(4);
    expect(r.body.resolvedToday).toBe(0);
  });

  it("done takes a note off the list but keeps it, with who and when; it can be reopened", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await change(request("/x", { method: "PATCH", body: { resolved: true } }), ctx(ids.psu)))!.status).toBe(200);
    const open = await readJson<{ notes: Note[]; resolvedToday: number }>(await list(request("/api/nms/handover")));
    expect(open.body.notes.map((n) => n.id)).not.toContain(ids.psu);
    expect(open.body.resolvedToday).toBe(1);
    const day = await readJson<{ day: string; notes: Note[] }>(await list(request(`/api/nms/handover?day=${today()}`)));
    expect(day.body.notes.find((n) => n.id === ids.psu)).toMatchObject({ resolvedBy: a.users.NOC_ENGINEER.name });
    expect(day.body.notes.find((n) => n.id === ids.psu)!.resolvedAt).not.toBeNull();
    expect((await change(request("/x", { method: "PATCH", body: { resolved: false } }), ctx(ids.psu)))!.status).toBe(200);
    expect((await readJson<{ notes: Note[] }>(await list(request("/api/nms/handover")))).body.notes.map((n) => n.id)).toContain(ids.psu);
    await change(request("/x", { method: "PATCH", body: { resolved: true } }), ctx(ids.psu));
  });

  it("only mistakes are deleted: by the author within an hour, or by an administrator", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await remove(request("/x", { method: "DELETE" }), ctx(ids.old)))!.status).toBe(403); // own, but 2 h old
    expect((await remove(request("/x", { method: "DELETE" }), ctx(ids.admins)))!.status).toBe(403); // someone else's
    expect((await remove(request("/x", { method: "DELETE" }), ctx(ids.fibre)))!.status).toBe(200); // own, just written
    await signInAs(a.users.ORG_ADMIN);
    expect((await remove(request("/x", { method: "DELETE" }), ctx(ids.old)))!.status).toBe(200);
    await signInAs(a.users.CUSTOMER_SUPPORT);
    expect((await change(request("/x", { method: "PATCH", body: { resolved: true } }), ctx(ids.admins)))!.status).toBe(403);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "NMS_HANDOVER_NOTE_DELETED" } })).toBe(2);
  });

  it("exports a day as CSV", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = (await exportDay(request(`/api/nms/handover/export?day=${today()}`)))!;
    expect(res.status).toBe(200);
    const csv = await res.text();
    expect(csv).toContain("Written,By,Important,Note,Status,Done at,Done by");
    expect(csv).toContain("Core-1 PSU replaced; watch temperature.");
    expect(csv).toContain(",done,");
    expect((await exportDay(request("/api/nms/handover/export?day=yesterday")))!.status).toBe(400);
  });
});

describe("wall figures", () => {
  it("devices up, ONTs online against the total, done today, and the poller heartbeat", async () => {
    const olt = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `olt-${a.tag}`, kind: "OLT", managementIp: "10.125.0.1", state: "UP", lastPolledAt: new Date(Date.now() - 10 * 60_000) } });
    await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `sw-${a.tag}`, kind: "SWITCH", managementIp: "10.125.0.2", state: "DOWN", lastPolledAt: new Date(Date.now() - 9 * 60_000) } });
    await prisma.nmsOnt.createMany({ data: [1, 2, 3].map((n) => ({ organizationId: a.id, deviceId: olt.id, ponIfIndex: 1, ontId: n, status: n === 3 ? "OFFLINE" : "ONLINE" })) });
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ devices: { up: number; total: number }; onts: { online: number; total: number }; poller: { stale: boolean }; resolvedToday: number }>(await wall());
    expect(r.body.devices).toEqual({ up: 1, total: 2 });
    expect(r.body.onts).toMatchObject({ online: 2, total: 3 });
    expect(r.body.resolvedToday).toBe(1);
    expect(r.body.poller.stale).toBe(true); // newest poll 9 minutes ago
    await prisma.nmsDevice.update({ where: { id: olt.id }, data: { lastPolledAt: new Date() } });
    expect((await readJson<{ poller: { stale: boolean } }>(await wall())).body.poller.stale).toBe(false);
  });
});
