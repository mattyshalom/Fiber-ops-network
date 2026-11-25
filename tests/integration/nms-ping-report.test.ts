import { beforeAll, describe, expect, it } from "vitest";
import { PATCH as change } from "@/app/api/nms/ping-targets/[id]/route";
import { GET as report } from "@/app/api/nms/ping-targets/[id]/report/route";
import { GET as list } from "@/app/api/nms/ping-targets/route";
import { intervals } from "@/lib/nms/ping-report";
import { runPingWatchCycle } from "@/lib/nms/ping-watch";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Ping watch report: the record of when an address stopped answering and came back (docs/p12-noc.md §13). */
let a: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const H = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms);

type Report = {
  windows: Array<{ key: string; summary: { availabilityPct: number; outages: number; unplannedMs: number; longestMs: number } }>;
  outages: Array<{ from: string; to: string | null; minutes: number }>;
  flapping: boolean; outages24h: number;
  series: Array<{ hour: string; checks: number; failPct: number; rttAvg: number | null; rttMax: number | null }>;
};

beforeAll(async () => {
  a = await createOrg("Ping report");
  ids.link = (await prisma.nmsPingTarget.create({ data: { organizationId: a.id, name: "Bank link", address: "203.0.113.5", icon: "link", state: "UP", createdAt: ago(10 * 24 * H) } })).id;
  // Ten days of history: one 2-hour outage 5 days ago, three short ones today (flapping), up now.
  const ev = (kind: string, msAgo: number) => ({ organizationId: a.id, targetId: ids.link, kind, at: ago(msAgo) });
  await prisma.nmsPingTargetEvent.createMany({ data: [
    ev("UP", 10 * 24 * H), ev("DOWN", 5 * 24 * H), ev("UP", 5 * 24 * H - 2 * H),
    ev("DOWN", 6 * H), ev("UP", 6 * H - 10 * 60_000), ev("DOWN", 4 * H), ev("UP", 4 * H - 5 * 60_000), ev("DOWN", 2 * H), ev("UP", 2 * H - 15 * 60_000),
  ] });
  const hour = new Date(Math.floor((Date.now() - 3 * H) / H) * H);
  await prisma.nmsPingTargetHour.create({ data: { organizationId: a.id, targetId: ids.link, hour, checks: 120, failures: 12, rttSum: 1080, rttCount: 108, rttMax: 40, lossSum: 1200 } });
});

describe("outages from the recorded changes", () => {
  it("pairs downs with ups, keeps an ongoing outage open and leaves paused time out", () => {
    const t = (h: number) => new Date(Date.UTC(2026, 0, 1, h));
    const r = intervals([{ kind: "DOWN", at: t(1) }, { kind: "UP", at: t(2) }, { kind: "DOWN", at: t(3) }, { kind: "PAUSED", at: t(4) }, { kind: "RESUMED", at: t(6) }, { kind: "DOWN", at: t(7) }], t(9).getTime());
    expect(r.down).toEqual([[t(1).getTime(), t(2).getTime()], [t(3).getTime(), t(4).getTime()], [t(7).getTime(), t(9).getTime()]]);
    expect(r.paused).toEqual([[t(4).getTime(), t(6).getTime()]]);
    expect(r.ongoing).toBe(true);
    // Down before the window: the outage starts at the window's beginning.
    expect(intervals([{ kind: "UP", at: t(2) }], t(3).getTime(), "DOWN").down).toEqual([[-Infinity, t(2).getTime()]]);
  });
});

describe("report", () => {
  it("availability for 24 h, 7 and 30 days, every outage newest first, flapping", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Report>(await report(request("/x?days=1"), ctx(ids.link)));
    expect(r.status).toBe(200);
    const [day, week, month] = r.body.windows;
    expect(day.summary.outages).toBe(3);
    expect(Math.round(day.summary.unplannedMs / 60_000)).toBe(30);
    expect(day.summary.availabilityPct).toBeCloseTo(100 - (30 / 1440) * 100, 2);
    expect(week.summary.outages).toBe(4);
    expect(Math.round(week.summary.longestMs / 60_000)).toBe(120);
    expect(month.summary.outages).toBe(4);
    expect(r.body.outages.map((o) => o.minutes)).toEqual([15, 5, 10, 120]);
    expect(r.body.flapping).toBe(true);
    expect(r.body.series).toEqual([expect.objectContaining({ checks: 120, failPct: 10, rttAvg: 10, rttMax: 40 })]);
  });

  it("downloads the outages as CSV", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const res = (await report(request("/x?days=30&format=csv"), ctx(ids.link)))!;
    const csv = await res.text();
    expect(res.headers.get("Content-Disposition")).toContain("ping-watch-203-0-113-5-outages.csv");
    expect(csv).toContain("Name,Address,Stopped responding,Came back,Minutes down");
    expect(csv.trim().split("\r\n")).toHaveLength(5);
  });

  it("the list carries 24-hour availability and the flapping flag for the cards", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<Array<{ id: string; availability24h: number; outages24h: number; flapping: boolean }>>(await list());
    expect(r.body.find((t) => t.id === ids.link)).toMatchObject({ outages24h: 3, flapping: true });
  });
});

describe("recording", () => {
  it("records when it really stopped answering (the first failed check), hourly statistics, and pauses", async () => {
    await prisma.organization.update({ where: { id: a.id }, data: { settings: {} } });
    const t = await prisma.nmsPingTarget.create({ data: { organizationId: a.id, name: "Shop", address: "203.0.113.9", icon: "building", state: "UP" } });
    let clock = Date.now();
    const deps = (ok: boolean) => ({ now: () => new Date(clock), ping: async () => (ok ? { ok: true, rttMs: 7, sent: 3, received: 3, lossPct: 0, jitterMs: 0 } : { ok: false, rttMs: null, sent: 3, received: 0, lossPct: 100, jitterMs: null }) });
    const firstFail = clock + 31_000;
    clock = firstFail; await runPingWatchCycle(deps(false));
    clock += 31_000; await runPingWatchCycle(deps(false));
    const down = await prisma.nmsPingTargetEvent.findFirstOrThrow({ where: { targetId: t.id, kind: "DOWN" } });
    expect(down.at.getTime()).toBe(firstFail); // not the confirming check 31 s later
    expect((await prisma.nmsPingTarget.findUniqueOrThrow({ where: { id: t.id } })).stateSince.getTime()).toBe(firstFail);
    clock += 31_000; await runPingWatchCycle(deps(true));
    const hours = await prisma.nmsPingTargetHour.findMany({ where: { targetId: t.id } });
    expect(hours.reduce((n, h) => n + h.checks, 0)).toBe(3);
    expect(hours.reduce((n, h) => n + h.failures, 0)).toBe(2);
    expect(hours.reduce((n, h) => n + h.rttSum, 0)).toBe(7);
    await signInAs(a.users.NOC_ENGINEER);
    await change(request("/x", { method: "PATCH", body: { enabled: false } }), ctx(t.id));
    await change(request("/x", { method: "PATCH", body: { enabled: true } }), ctx(t.id));
    expect((await prisma.nmsPingTargetEvent.findMany({ where: { targetId: t.id }, orderBy: { id: "asc" } })).map((e) => e.kind)).toEqual(["DOWN", "UP", "PAUSED", "RESUMED"]);
  });
});
