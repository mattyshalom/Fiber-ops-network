import { describe, expect, it } from "vitest";
import { timingMatches, type OntEvent, type SessionEvent } from "@/lib/nms/ont-timing";

const T0 = new Date("2026-11-24T08:00:00Z").getTime();
const at = (min: number) => new Date(T0 + min * 60_000);
const ont = (ontId: string, kind: OntEvent["kind"], min: number): OntEvent => ({ ontId, kind, at: at(min) });
const ses = (username: string, kind: SessionEvent["kind"], min: number): SessionEvent => ({ username, kind, at: at(min) });

describe("matching ONTs to PPPoE logins by timing", () => {
  it("an ONT that drops and returns with the same login twice is matched", () => {
    const m = timingMatches(
      [ont("o1", "OFFLINE", 5), ont("o1", "ONLINE", 65), ont("o2", "OFFLINE", 300)],
      [ses("ada", "STOP", 2), ses("ada", "START", 63), ses("bayo", "STOP", 299), ses("zed", "STOP", 120)],
    );
    expect([...m.entries()]).toEqual([["o1", { username: "ada", hits: 2 }]]); // o2 only once: not enough
  });

  it("ignores moments when many sessions change together, and ties", () => {
    const area = [ses("a", "STOP", 2), ses("b", "STOP", 2), ses("c", "STOP", 3)];
    expect(timingMatches([ont("o1", "OFFLINE", 5), ont("o1", "OFFLINE", 105)], [...area, ses("a", "STOP", 102), ses("b", "STOP", 103)]).size).toBe(0);
    expect(timingMatches([ont("o1", "OFFLINE", 5), ont("o1", "OFFLINE", 105)], [ses("a", "STOP", 2), ses("b", "STOP", 102)]).size).toBe(0);
  });

  it("only counts sessions from 7 minutes before to 1 minute after the ONT change", () => {
    expect(timingMatches([ont("o1", "OFFLINE", 10), ont("o1", "OFFLINE", 110)], [ses("a", "STOP", 2), ses("a", "STOP", 112)]).size).toBe(0);
    expect(timingMatches([ont("o1", "OFFLINE", 10), ont("o1", "OFFLINE", 110)], [ses("a", "STOP", 4), ses("a", "STOP", 110.5)]).get("o1")).toEqual({ username: "a", hits: 2 });
  });
});
