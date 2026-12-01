import { describe, expect, it } from "vitest";
import { presetRange } from "@/app/jobs-timesheets";
import { buildTimesheet, hm, jobTimes, localDate, localTime, startOfLocalDay } from "@/lib/jobs/timesheets";

const at = (iso: string) => new Date(iso);
const TZ = "Africa/Lagos"; // UTC+1

describe("time sheets", () => {
  it("travel and on-site time from the three buttons; missing presses and long stretches are flagged", () => {
    expect(jobTimes({ startedAt: at("2026-12-01T08:00:00Z"), arrivedAt: at("2026-12-01T08:35:00Z"), doneAt: at("2026-12-01T10:05:00Z") })).toEqual({ travel: 35, onSite: 90, total: 125, flags: [] });
    // Finished straight away: finishing fills the missing times with the same moment.
    const t = at("2026-12-01T10:00:00Z");
    expect(jobTimes({ startedAt: t, arrivedAt: t, doneAt: t })).toEqual({ travel: null, onSite: null, total: 0, flags: ["On my way was not pressed", "On site was not pressed"] });
    // On site pressed without On my way (moving straight to On site sets both to that moment).
    expect(jobTimes({ startedAt: t, arrivedAt: t, doneAt: at("2026-12-01T11:00:00Z") })).toMatchObject({ travel: null, onSite: 60, flags: ["On my way was not pressed"] });
    expect(jobTimes({ startedAt: at("2026-12-01T08:00:00Z"), arrivedAt: at("2026-12-01T08:30:00Z"), doneAt: at("2026-12-02T08:30:00Z") }).flags).toEqual(["On site 24:00: check"]);
    expect(hm(125)).toBe("2:05");
  });

  it("days in the organization's time zone: a job finished at 23:30 in Lagos counts that day", () => {
    expect(localDate(at("2026-12-01T22:30:00Z"), TZ)).toBe("2026-12-01");
    expect(localDate(at("2026-12-01T23:30:00Z"), TZ)).toBe("2026-12-02");
    expect(localTime(at("2026-12-01T07:05:00Z"), TZ)).toBe("08:05");
    expect(startOfLocalDay("2026-12-01", TZ).toISOString()).toBe("2026-11-30T23:00:00.000Z");
    expect(startOfLocalDay("2026-07-01", "Europe/London").toISOString()).toBe("2026-06-30T23:00:00.000Z"); // summer time
  });

  it("per person and day: jobs, first start, last finish, totals and jobs to check", () => {
    const ada = { id: "u1", displayName: "Ada" };
    const rows = [
      { id: BigInt(1), kind: "INCIDENT" as const, title: "Fault", assignedTo: ada, customer: null, startedAt: at("2026-12-01T07:00:00Z"), arrivedAt: at("2026-12-01T07:30:00Z"), doneAt: at("2026-12-01T09:00:00Z") },
      { id: BigInt(2), kind: "INSTALL" as const, title: "Install", assignedTo: ada, customer: { accountRef: "IFB1", name: "Chi" }, startedAt: at("2026-12-01T12:00:00Z"), arrivedAt: at("2026-12-01T12:20:00Z"), doneAt: at("2026-12-01T15:20:00Z") },
      { id: BigInt(3), kind: "MAINTENANCE" as const, title: "UPS", assignedTo: ada, customer: null, startedAt: at("2026-12-02T09:00:00Z"), arrivedAt: at("2026-12-02T09:00:00Z"), doneAt: at("2026-12-02T09:00:00Z") },
      { id: BigInt(4), kind: "MAINTENANCE" as const, title: "Nobody", assignedTo: null, customer: null, startedAt: null, arrivedAt: null, doneAt: at("2026-12-02T09:00:00Z") },
    ];
    const [p] = buildTimesheet(rows, TZ);
    expect(p.days.map((d) => [d.date, d.jobs, d.travel, d.onSite, d.total, d.firstStart, d.lastDone, d.flagged])).toEqual([
      ["2026-12-01", 2, 50, 270, 320, "08:00", "16:20", 0],
      ["2026-12-02", 1, 0, 0, 0, "10:00", "10:00", 1],
    ]);
    expect(p.totals).toEqual({ days: 2, jobs: 3, travel: 50, onSite: 270, total: 320, flagged: 1 });
    expect(p.jobs[1]).toMatchObject({ customer: "IFB1 Chi", onTheWay: "13:00", onSiteAt: "13:20", doneAtText: "16:20" });
  });

  it("period presets: weeks run Monday to Sunday", () => {
    const wed = new Date(2026, 11, 2); // Wednesday 2 Dec 2026
    expect(presetRange("week", wed)).toEqual({ from: "2026-11-30", to: "2026-12-02" });
    expect(presetRange("lastWeek", wed)).toEqual({ from: "2026-11-23", to: "2026-11-29" });
    expect(presetRange("month", wed)).toEqual({ from: "2026-12-01", to: "2026-12-02" });
    expect(presetRange("lastMonth", wed)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });
});
