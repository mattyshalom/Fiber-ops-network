import { describe, expect, it } from "vitest";
import { calculateBusinessMinutes, getIncidentSlaState, type IncidentSlaPolicy, type IncidentSlaSchedule } from "./incident-sla";

const weekdaySchedule: IncidentSlaSchedule = {
  timeZone: "UTC",
  workingDays: [1, 2, 3, 4, 5],
  startTime: "09:00",
  endTime: "17:00",
};

describe("incident SLA working-time calculations", () => {
  it("counts only the overlap with configured working hours", () => {
    const minutes = calculateBusinessMinutes(
      new Date("2026-10-19T08:00:00.000Z"),
      new Date("2026-10-19T10:30:00.000Z"),
      weekdaySchedule,
    );
    expect(minutes).toBe(90);
  });

  it("pauses overnight and across non-working days", () => {
    const minutes = calculateBusinessMinutes(
      new Date("2026-10-23T16:00:00.000Z"),
      new Date("2026-10-26T10:00:00.000Z"),
      weekdaySchedule,
    );
    expect(minutes).toBe(120);
  });

  it("uses the configured timezone across a daylight-saving transition", () => {
    const minutes = calculateBusinessMinutes(
      new Date("2026-03-08T06:00:00.000Z"),
      new Date("2026-03-08T08:00:00.000Z"),
      { timeZone: "America/New_York", workingDays: [0], startTime: "01:00", endTime: "04:00" },
    );
    expect(minutes).toBe(120);
  });

  it("reports an active mapped incident as overdue after its working-time target", () => {
    const policy: IncidentSlaPolicy = {
      enabled: true,
      ...weekdaySchedule,
      targets: [{ severity: "HIGH", tier: "MINOR", targetMinutes: 60 }],
    };
    const state = getIncidentSlaState({
      severity: "HIGH",
      createdAt: new Date("2026-10-19T09:00:00.000Z"),
      closedAt: null,
    }, policy, new Date("2026-10-19T10:30:00.000Z"));

    expect(state).toMatchObject({ targetMinutes: 60, elapsedMinutes: 90, remainingMinutes: -30, overdue: true });
  });

  it("does not report an incident when its severity has no target or it is closed", () => {
    const policy: IncidentSlaPolicy = {
      enabled: true,
      ...weekdaySchedule,
      targets: [{ severity: "HIGH", tier: "MINOR", targetMinutes: 60 }],
    };
    const incident = {
      severity: "LOW" as const,
      createdAt: new Date("2026-10-19T09:00:00.000Z"),
      closedAt: null,
    };
    expect(getIncidentSlaState(incident, policy, new Date("2026-10-19T12:00:00.000Z"))).toBeNull();
    expect(getIncidentSlaState({ ...incident, severity: "HIGH", closedAt: new Date() }, policy)).toBeNull();
  });
});
