import { describe, expect, it } from "vitest";
import { noticeLines, noticesFor, stillTrue, type JobState } from "@/lib/jobs/notices";

const t1 = new Date("2026-12-02T09:00:00Z"); const t2 = new Date("2026-12-02T13:00:00Z");
const s = (assignedToId: string | null, status: JobState["status"] = assignedToId ? "ASSIGNED" : "OPEN", scheduledAt: Date | null = t1): JobState => ({ assignedToId, status, scheduledAt });

describe("who is told what about a job", () => {
  it("a new job tells its technician, unless they made it themselves", () => {
    expect(noticesFor(null, s("ada"), "noc")).toEqual([{ userId: "ada", kind: "ASSIGNED" }]);
    expect(noticesFor(null, s("ada"), "ada")).toEqual([]);
    expect(noticesFor(null, s(null), "noc")).toEqual([]);
  });

  it("reassigning tells both; a new time tells the technician; cancelling tells who had it", () => {
    expect(noticesFor(s("ada"), s("bayo"), "noc")).toEqual([{ userId: "bayo", kind: "ASSIGNED" }, { userId: "ada", kind: "UNASSIGNED" }]);
    expect(noticesFor(s("ada"), s(null), "noc")).toEqual([{ userId: "ada", kind: "UNASSIGNED" }]);
    expect(noticesFor(s("ada"), s("ada", "ASSIGNED", t2), "noc")).toEqual([{ userId: "ada", kind: "RESCHEDULED" }]);
    expect(noticesFor(s("ada", "EN_ROUTE"), s("ada", "CANCELLED"), "noc")).toEqual([{ userId: "ada", kind: "CANCELLED" }]);
    // Moving it along, finishing it, or nothing changing: no message.
    expect(noticesFor(s("ada"), s("ada", "EN_ROUTE"), "ada")).toEqual([]);
    expect(noticesFor(s("ada", "ON_SITE"), s("ada", "DONE"), "noc")).toEqual([]);
    expect(noticesFor(s("ada"), s("ada"), "noc")).toEqual([]);
  });

  it("a notice is sent only if still true when its turn comes", () => {
    const job = { id: BigInt(7), title: "Fault: fibre cut", status: "ASSIGNED" as const, assignedToId: "ada", scheduledAt: t1, address: "12 Fibre Close" };
    expect([stillTrue("ASSIGNED", "ada", job), stillTrue("ASSIGNED", "bayo", job), stillTrue("UNASSIGNED", "bayo", job), stillTrue("UNASSIGNED", "ada", job)]).toEqual([true, false, true, false]);
    expect(stillTrue("CANCELLED", "ada", { ...job, status: "CANCELLED" })).toBe(true);
    expect(stillTrue("RESCHEDULED", "ada", { ...job, status: "DONE" })).toBe(false);
  });

  it("one line per job, a new job beats a new time", () => {
    const job = { id: BigInt(7), title: "Fault: fibre cut", status: "ASSIGNED" as const, assignedToId: "ada", scheduledAt: t1, address: "12 Fibre Close" };
    const lines = noticeLines([{ kind: "RESCHEDULED", job }, { kind: "ASSIGNED", job }, { kind: "CANCELLED", job: { ...job, id: BigInt(8), title: "Survey: Bayo" } }], "Africa/Lagos");
    expect(lines.map((l) => [l.jobId, l.kind])).toEqual([["7", "ASSIGNED"], ["8", "CANCELLED"]]);
    expect(lines[0].text).toBe("New job #7: Fault: fibre cut (Wed 2 Dec, 10:00 · 12 Fibre Close)");
    expect(lines[1].text).toBe("Cancelled: job #8 Survey: Bayo");
  });
});
