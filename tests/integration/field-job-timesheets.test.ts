import { beforeAll, describe, expect, it } from "vitest";
import { GET as timesheets } from "@/app/api/jobs/timesheets/route";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Technician time sheets (2026-12-01) through the API: who sees what, day boundaries, Excel. */
let a: Awaited<ReturnType<typeof createOrg>>;
let bayo = "";
type Sheet = { canSeeEveryone: boolean; people: Array<{ user: { id: string }; days: Array<{ date: string; total: number }>; totals: { jobs: number; total: number; flagged: number } }> };
const get = (q: string) => timesheets(request(`/api/jobs/timesheets?${q}`));

beforeAll(async () => {
  a = await createOrg("Time sheets");
  bayo = (await prisma.user.create({ data: { organizationId: a.id, email: `bayo-ts-${a.tag}@it.invalid`, displayName: "Bayo", role: "ENGINEER", passwordHash: "x" } })).id;
  const job = (assignedToId: string, title: string, started: string, arrived: string, done: string) => prisma.fieldJob.create({ data: { organizationId: a.id, kind: "MAINTENANCE", title, status: "DONE", assignedToId,
    startedAt: new Date(started), arrivedAt: new Date(arrived), doneAt: new Date(done) } });
  await job(a.users.ENGINEER.id, "Morning fault", "2026-11-02T07:00:00Z", "2026-11-02T07:30:00Z", "2026-11-02T09:00:00Z"); // 2:00
  await job(a.users.ENGINEER.id, "Late repair", "2026-11-02T21:00:00Z", "2026-11-02T21:30:00Z", "2026-11-02T22:30:00Z"); // 23:30 Lagos: still 2 Nov, 1:30
  await job(a.users.ENGINEER.id, "After midnight", "2026-11-02T22:40:00Z", "2026-11-02T22:50:00Z", "2026-11-02T23:30:00Z"); // 00:30 Lagos: 3 Nov
  await job(bayo, "Quick visit", "2026-11-02T10:00:00Z", "2026-11-02T10:00:00Z", "2026-11-02T10:00:00Z"); // nothing pressed
  // Not counted: open, and another organization's.
  await prisma.fieldJob.create({ data: { organizationId: a.id, kind: "MAINTENANCE", title: "Still open", status: "ON_SITE", assignedToId: bayo, startedAt: new Date("2026-11-02T11:00:00Z"), arrivedAt: new Date("2026-11-02T11:10:00Z") } });
});

describe("time sheets", () => {
  it("a dispatcher sees everyone, by person and day, in Lagos time", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Sheet>(await get("from=2026-11-02&to=2026-11-02"));
    expect(r.status).toBe(200);
    expect(r.body.canSeeEveryone).toBe(true);
    const eng = r.body.people.find((p) => p.user.id === a.users.ENGINEER.id)!;
    expect(eng.days).toEqual([expect.objectContaining({ date: "2026-11-02", total: 210 })]); // the 00:30 job belongs to 3 Nov
    expect(r.body.people.find((p) => p.user.id === bayo)!.totals).toMatchObject({ jobs: 1, total: 0, flagged: 1 });
    const two = await readJson<Sheet>(await get("from=2026-11-02&to=2026-11-03"));
    expect(two.body.people.find((p) => p.user.id === a.users.ENGINEER.id)!.days.map((d) => [d.date, d.total])).toEqual([["2026-11-02", 210], ["2026-11-03", 50]]);
    const one = await readJson<Sheet>(await get(`from=2026-11-02&to=2026-11-03&userId=${bayo}`));
    expect(one.body.people.map((p) => p.user.id)).toEqual([bayo]);
  });

  it("a technician sees only their own, whatever they ask for", async () => {
    await signInAs(a.users.ENGINEER);
    const r = await readJson<Sheet>(await get(`from=2026-11-01&to=2026-11-30&userId=${bayo}`));
    expect(r.body.canSeeEveryone).toBe(false);
    expect(r.body.people.map((p) => p.user.id)).toEqual([a.users.ENGINEER.id]);
    expect(r.body.people[0].totals).toMatchObject({ jobs: 3, total: 260 });
  });

  it("Excel with summary, days and jobs; bad or long ranges are refused", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const x = (await get("from=2026-11-01&to=2026-11-30&format=xlsx"))!;
    expect(x.status).toBe(200);
    expect(x.headers.get("content-disposition")).toContain("timesheets-2026-11-01-to-2026-11-30.xlsx");
    const bytes = Buffer.from(await x.arrayBuffer());
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.includes(Buffer.from("xl/worksheets/sheet3.xml"))).toBe(true);
    expect((await get("from=2026-11-30&to=2026-11-01"))!.status).toBe(400);
    expect((await get("from=2026-01-01&to=2026-12-31"))!.status).toBe(400);
    expect((await get("from=yesterday&to=today"))!.status).toBe(400);
  });
});
