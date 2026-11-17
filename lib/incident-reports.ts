export type IncidentReportSummaryRecord = {
  status: string;
  severity: string;
  confirmationRound: number;
  createdAt: Date;
  resolvedAt: Date | null;
  closedAt: Date | null;
};

export function summarizeIncidentReport(records: IncidentReportSummaryRecord[]) {
  const resolutionDurations = records.flatMap(({ createdAt, resolvedAt }) => resolvedAt
    ? [(resolvedAt.getTime() - createdAt.getTime()) / 3_600_000]
    : []);
  const averageResolutionHours = resolutionDurations.length
    ? Number((resolutionDurations.reduce((total, hours) => total + hours, 0) / resolutionDurations.length).toFixed(1))
    : null;
  const severityCounts = records.reduce<Record<string, number>>((counts, { severity }) => {
    counts[severity] = (counts[severity] ?? 0) + 1;
    return counts;
  }, {});

  return {
    total: records.length,
    active: records.filter(({ status }) => status !== "CLOSED" && status !== "RESOLVED").length,
    awaitingCustomer: records.filter(({ status }) => status === "AWAITING_CUSTOMER").length,
    closed: records.filter(({ status }) => status === "CLOSED").length,
    reopened: records.filter(({ confirmationRound }) => confirmationRound > 1).length,
    averageResolutionHours,
    severityCounts,
  };
}
