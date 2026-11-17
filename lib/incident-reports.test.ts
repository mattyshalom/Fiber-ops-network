import { describe, expect, it } from "vitest";
import { summarizeIncidentReport, type IncidentReportSummaryRecord } from "./incident-reports";

const records: IncidentReportSummaryRecord[] = [
  {
    status: "CLOSED",
    severity: "HIGH",
    confirmationRound: 2,
    createdAt: new Date("2026-10-22T09:00:00.000Z"),
    resolvedAt: new Date("2026-10-22T11:00:00.000Z"),
    closedAt: new Date("2026-10-22T11:30:00.000Z"),
  },
  {
    status: "AWAITING_CUSTOMER",
    severity: "HIGH",
    confirmationRound: 1,
    createdAt: new Date("2026-10-22T09:00:00.000Z"),
    resolvedAt: new Date("2026-10-22T12:00:00.000Z"),
    closedAt: null,
  },
  {
    status: "OPEN",
    severity: "LOW",
    confirmationRound: 1,
    createdAt: new Date("2026-10-22T09:00:00.000Z"),
    resolvedAt: null,
    closedAt: null,
  },
];

describe("incident report metrics", () => {
  it("summarizes status, reopen, severity and resolution-time metrics", () => {
    expect(summarizeIncidentReport(records)).toEqual({
      total: 3,
      active: 2,
      awaitingCustomer: 1,
      closed: 1,
      reopened: 1,
      averageResolutionHours: 2.5,
      severityCounts: { HIGH: 2, LOW: 1 },
    });
  });

  it("returns a null average when no incidents have been resolved", () => {
    expect(summarizeIncidentReport([records[2]]).averageResolutionHours).toBeNull();
  });
});
