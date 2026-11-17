import { describe, expect, it } from "vitest";
import { CATCH_UP_AFTER_MS, formatDailyTime, needsCatchUp, nextRunAt, parseDailyTime } from "@/lib/p5/schedule";

// Dates are built in local time, matching how the worker schedules.
const local = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi, 0, 0);

describe("parseDailyTime", () => {
  it("accepts 24-hour HH:MM", () => {
    expect(parseDailyTime("02:00")).toEqual({ hour: 2, minute: 0 });
    expect(parseDailyTime("2:30")).toEqual({ hour: 2, minute: 30 });
    expect(parseDailyTime(" 23:59 ")).toEqual({ hour: 23, minute: 59 });
  });
  it("rejects anything else", () => {
    for (const bad of ["24:00", "12:60", "2am", "", "02-00", undefined, null]) expect(parseDailyTime(bad)).toBeNull();
  });
  it("round-trips through formatDailyTime", () => {
    expect(formatDailyTime({ hour: 2, minute: 5 })).toBe("02:05");
  });
});

describe("nextRunAt", () => {
  const at2 = { hour: 2, minute: 0 };
  it("is later today when the time has not passed", () => {
    expect(nextRunAt(local(2026, 11, 13, 1, 30), at2)).toEqual(local(2026, 11, 13, 2, 0));
  });
  it("is tomorrow when the time has passed or is now", () => {
    expect(nextRunAt(local(2026, 11, 13, 15, 0), at2)).toEqual(local(2026, 11, 14, 2, 0));
    expect(nextRunAt(local(2026, 11, 13, 2, 0), at2)).toEqual(local(2026, 11, 14, 2, 0));
  });
  it("rolls over month and year ends", () => {
    expect(nextRunAt(local(2026, 12, 31, 23, 0), at2)).toEqual(local(2027, 1, 1, 2, 0));
  });
});

describe("needsCatchUp", () => {
  const now = local(2026, 11, 13, 9, 0);
  it("runs when never run or older than 26 hours", () => {
    expect(needsCatchUp(null, now)).toBe(true);
    expect(needsCatchUp(new Date(now.getTime() - CATCH_UP_AFTER_MS - 1), now)).toBe(true);
  });
  it("waits when the last run is recent", () => {
    expect(needsCatchUp(new Date(now.getTime() - 7 * 60 * 60 * 1000), now)).toBe(false);
  });
});
