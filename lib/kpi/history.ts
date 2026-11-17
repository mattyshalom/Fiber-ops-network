/**
 * Quarterly and yearly summaries from signed monthly appraisals (pure; unit-tested).
 * Only signed months count: drafts and unsigned months are shown as gaps, not guessed.
 */
export type SignedMonth = { period: string; rating: number | null; overallScore: number | null; acknowledged: boolean };

const average = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : null);

export function summarizeYear(year: number, signed: SignedMonth[]) {
  const months = Array.from({ length: 12 }, (_, i) => {
    const period = `${year}-${String(i + 1).padStart(2, "0")}`;
    const found = signed.find((s) => s.period === period);
    return found ? { ...found, signed: true } : { period, rating: null, overallScore: null, acknowledged: false, signed: false };
  });
  const roll = (list: typeof months) => {
    const done = list.filter((m) => m.signed);
    return {
      signedMonths: done.length,
      averageRating: average(done.flatMap((m) => (m.rating === null ? [] : [m.rating]))),
      averageScore: average(done.flatMap((m) => (m.overallScore === null ? [] : [m.overallScore]))),
    };
  };
  return {
    year,
    months,
    quarters: [0, 1, 2, 3].map((q) => ({ quarter: q + 1, ...roll(months.slice(q * 3, q * 3 + 3)) })),
    total: roll(months),
  };
}

export { csvCell } from "@/lib/csv";
