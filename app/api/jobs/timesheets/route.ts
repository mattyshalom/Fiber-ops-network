import { NextResponse } from "next/server";
import { jobsSession } from "@/lib/jobs/access";
import { canDispatch, KIND_LABEL } from "@/lib/jobs/service";
import { DAY, hm, MAX_DAYS, timesheet } from "@/lib/jobs/timesheets";
import { workbook, xlsxResponse } from "@/lib/xlsx/writer";

/**
 * GET /api/jobs/timesheets?from=YYYY-MM-DD&to=YYYY-MM-DD[&userId=][&format=xlsx]
 * Technicians' hours from their finished jobs (lib/jobs/timesheets.ts). Dispatchers see everyone
 * (or one person); everyone else sees only themselves. At most 93 days at a time.
 */
export async function GET(request: Request) {
  const { session, response } = await jobsSession();
  if (!session) return response;
  const q = new URL(request.url).searchParams;
  const from = q.get("from") ?? ""; const to = q.get("to") ?? "";
  if (!DAY.test(from) || !DAY.test(to) || from > to) return NextResponse.json({ error: "Choose a start and end day." }, { status: 400 });
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > MAX_DAYS) return NextResponse.json({ error: `Choose at most ${MAX_DAYS} days.` }, { status: 400 });
  const dispatcher = canDispatch(session.role);
  const asked = q.get("userId");
  const userId = dispatcher ? (asked && /^[0-9a-f-]{36}$/i.test(asked) ? asked : null) : session.id;
  const sheet = await timesheet(session.organizationId, from, to, userId);

  if (q.get("format") !== "xlsx") {
    return NextResponse.json({ ...sheet, canSeeEveryone: dispatcher });
  }
  const h = (m: number | null) => (m === null ? null : Math.round((m / 60) * 100) / 100);
  const file = workbook([
    { name: "Summary", columns: [{ header: "Technician", width: 26 }, { header: "Days worked" }, { header: "Jobs" }, { header: "Travel (hours)" }, { header: "On site (hours)" }, { header: "Total (hours)" }, { header: "Jobs to check" }],
      rows: sheet.people.map((p) => [p.user.displayName, p.totals.days, p.totals.jobs, h(p.totals.travel), h(p.totals.onSite), h(p.totals.total), p.totals.flagged]) },
    { name: "Days", columns: [{ header: "Technician", width: 26 }, { header: "Day", width: 12 }, { header: "Jobs" }, { header: "First start" }, { header: "Last finish" }, { header: "Travel (hours)" }, { header: "On site (hours)" }, { header: "Total (hours)" }, { header: "Jobs to check" }],
      rows: sheet.people.flatMap((p) => p.days.map((d) => [p.user.displayName, d.date, d.jobs, d.firstStart, d.lastDone, h(d.travel), h(d.onSite), h(d.total), d.flagged])) },
    { name: "Jobs", columns: [{ header: "Technician", width: 26 }, { header: "Day", width: 12 }, { header: "Job" }, { header: "Kind", width: 16 }, { header: "Title", width: 40 }, { header: "Customer", width: 28 }, { header: "On my way" }, { header: "On site" }, { header: "Finished" }, { header: "Travel (h:mm)" }, { header: "On site (h:mm)" }, { header: "To check", width: 40 }],
      rows: sheet.people.flatMap((p) => p.jobs.map((j) => [p.user.displayName, j.date, Number(j.id), KIND_LABEL[j.kind], j.title, j.customer, j.onTheWay, j.onSiteAt, j.doneAtText, j.travel === null ? null : hm(j.travel), j.onSite === null ? null : hm(j.onSite), j.flags.join("; ") || null])) },
  ]);
  return xlsxResponse(file, `timesheets-${from}-to-${to}.xlsx`);
}
