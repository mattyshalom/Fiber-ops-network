# Staff KPIs and monthly appraisals

Status: built (2026-11-16). Switch: `KPI_ENABLED=true` (default off; with it off every
`/api/kpi/*` route answers 404 and the **Performance** item is hidden).

## 1. What was agreed

| Question | Decision |
|---|---|
| Appraisal period | Monthly. The current month is always visible "to date"; a month can be signed once it has ended. |
| What staff see | Their own scorecard, and their role's average per metric. Never a colleague's name or figures. |
| Score | Each metric is scored 0–100 against its target and combined by weight into an **advisory** overall score. The appraiser's rating (1–5) and comment are the appraisal. |
| Appraisers | Administrators appraise everyone; field supervisors also appraise the field engineers in their team (and any engineer not yet in a team). Nobody appraises themselves. Administrators have no KPIs of their own. |

## 2. Principles

- **Outcomes, not activity.** Quality and timeliness are scored. Volume ("how many
  jobs") is shown as *workload*, never scored, because it depends on what work a
  person is given.
- **Each role is scored only on what it controls** (§3). Where one incident passes
  through several people, each is timed on their own step.
- **Nothing extra to fill in.** Figures come from records the app already keeps:
  incident and survey history (the audit log), alarms, closure inspections,
  punch items and project stages.
- **Enough data first.** A metric needs at least 3 records in the month before it is
  scored; otherwise it shows "Needs 3 records". The overall score uses only the
  metrics that were scored and says how much of the role's weight that covers.
- **Fairness.** An appraiser can leave a record out with a reason (for example
  "estate refused access"). It stays visible, struck through, with the reason, to
  the person as well. A record left out is left out of every metric it feeds.
- **Privacy.** Role averages are shown only when at least 3 people of that role
  have data, so nobody can work out a colleague's figures.
- **Frozen when signed.** Signing stores the scorecard as it was. Later changes
  (a late reopening, a new exclusion, new targets) do not alter a signed month.

## 3. Metrics

Targets and weights below are the defaults; administrators change them under
Performance → Targets. "Time" metrics are the **median**, in working minutes when
incident SLA working hours are set (Incident SLA targets), otherwise clock time.

| Role | Metric | Measured as | Default target | Weight |
|---|---|---|---|---|
| Field engineer | Fixed within SLA | incidents I resolved within the SLA target for their severity, counted from dispatch to engineering (needs SLA targets on) | 85% | 35 |
| | First-time fix | incidents I resolved that were not reopened as "still down" | 90% | 30 |
| | Time to acknowledge | dispatch → my acknowledgement | ≤ 30 min | 15 |
| | Surveys verified first time | my submissions verified rather than sent back | 90% | 20 |
| Field supervisor | Field team fixed within SLA | all field engineers' fixes | 85% | 40 |
| | Field team first-time fix | all field engineers' fixes | 90% | 30 |
| | Closure inspections up to date | closures inspected within their cadence at month end | 90% | 30 |
| NOC engineer | Critical/major alarm acknowledged | alarm opened → my acknowledgement, clock time; alarms held back by maintenance or an upstream failure are not counted (only with monitoring on) | ≤ 10 min | 30 |
| | Time to dispatch or resolve | incident reaches the NOC → I dispatch it or resolve it remotely | ≤ 30 min | 30 |
| | Remote fixes that held | my NOC resolutions not reopened | 90% | 20 |
| | Survey review time | submitted → my verify / send back | ≤ 480 min | 20 |
| Customer support | Time to triage | reported (or reopened) → I pass it to the NOC | ≤ 15 min | 50 |
| | Time to confirm with the customer | resolved → my first customer contact | ≤ 60 min | 50 |
| Network planner | Survey review time | as above | ≤ 480 min | 50 |
| | Punch items closed on time | my punch items due this month, closed by the due date (waived items not counted) | 90% | 50 |

Workload shown with each role (not scored): incidents resolved, surveys submitted,
closure inspections, incidents handled, alarms acknowledged, surveys reviewed,
customer contacts, incidents closed with the customer, project stages completed.

Scoring: for a rate, `score = value ÷ target × 100` (capped at 100); for a time,
100 at or under the target, otherwise `target ÷ value × 100`. Overall = weighted
average of the scored metrics. Suggested rating (a starting point only):
≥ 90 → 5, ≥ 75 → 4, ≥ 60 → 3, ≥ 40 → 2, else 1.

When a record counts: in the month the step happened (the fix, the
acknowledgement, the review). A fix that is reopened later counts as not held
from then on, until the month is signed.

## 4. The monthly appraisal

1. During the month everyone can follow their own figures ("month to date").
2. After the month ends, the appraiser opens **Performance → Team**, reviews each
   person's scorecard and the records behind each metric, leaves out unfair
   records with a reason, then chooses a rating and writes a comment (what went
   well, what to improve). Drafts are visible only to appraisers.
3. **Sign** freezes the scorecard. The person sees a badge on Performance.
4. The person reads it and presses **I have read this appraisal**, optionally with
   a response. Both are kept with the appraisal.
5. An administrator can **reopen** a signed appraisal (back to draft; it must be
   signed and acknowledged again).

Every save, signature, reopening, acknowledgement, exclusion and target change is
in Audit history.

## 5. Supervisor teams

Administrators put each field engineer in a field supervisor's team from
**Performance → Team** (the Supervisor column). Then:

- only that supervisor (or an administrator) appraises the engineer;
- the supervisor's "Field team …" figures count only their own engineers.

Until teams are set up nothing changes: an engineer with no supervisor can be
appraised by any field supervisor, and a supervisor with nobody assigned answers
for every engineer who has no supervisor. Closure inspections up to date is still
measured across all closures (closures are not yet assigned to areas).

## 6. Year history and HR export

- Every scorecard ends with **{year} so far**: the rating and score of each signed
  month, with quarter and year averages. Only signed months count; unsigned months
  are shown as gaps, never estimated.
- Administrators download **{year} appraisals (CSV)** from the team list: one row per
  person per signed month (name, e-mail, role, advisory score, rating, appraiser,
  signed and acknowledged dates, the appraiser's comment and the person's response).
  Drafts are never exported. Text cells are protected against spreadsheet formulas,
  and every export is recorded in Audit history.

## 7. API

| Route | Who | |
|---|---|---|
| `GET /api/kpi/team?period=YYYY-MM` | appraisers | people I appraise, overall score, appraisal status |
| `GET /api/kpi/people/:userId\|me?period=` | the person, their appraisers | scorecard with the records behind each metric |
| `PUT /api/kpi/people/:userId/appraisal` | appraisers | `{ period, action: save\|sign\|reopen, rating?, comment? }` |
| `POST /api/kpi/people/me/acknowledge` | the person | `{ period, comment? }` |
| `GET /api/kpi/me/pending` | the person | signed months not yet acknowledged |
| `POST /api/kpi/exclusions` / `DELETE /api/kpi/exclusions/:id` | appraisers of that person | `{ userId, entityType, entityId, reason }` |
| `GET /api/kpi/targets` / `PUT /api/kpi/targets` | everyone / administrators | `{ role, metrics: [{ metric, target, weight, enabled }] }` |
| `PUT /api/kpi/people/:userId/supervisor` | administrators | `{ supervisorId \| null }` (field engineers only) |
| `GET /api/kpi/people/:userId\|me/history?year=` | the person, their appraisers | signed months with quarter and year averages |
| `GET /api/kpi/export?year=` | administrators | CSV of signed appraisals |

Months are in the time zone of the incident SLA settings, else `P5_TIME_ZONE`, else
Africa/Lagos. Future months are refused.

## 8. Data

Migration `20261117150000_staff_kpi`: `KpiTarget` (an organization's target and
weight per role and metric), `KpiExclusion` (record left out of one person's
figures, with reason), `KpiAppraisal` (one per person per month: status, rating,
comment, frozen snapshot, acknowledgement and response). It also adds an index on
`AuditEvent (organizationId, entityType, entityId)`, used to read incident and
survey history. On a large audit table this index takes a moment to build during
the migration. Migration `20261117170000_kpi_supervisors` adds `User.supervisorId`
(a field engineer's supervisor; cleared if the supervisor is deleted).

Code: `lib/kpi/catalog.ts` (metrics, scoring; pure), `lib/kpi/attribution.ts` (who
gets credit for each step; pure), `lib/kpi/collect.ts` (loads a month), `lib/kpi/history.ts` (year summary, CSV cells; pure),
`lib/kpi/service.ts`, `lib/kpi/access.ts`, `app/api/kpi/*`, `app/kpi-workspace.tsx`.

## 9. Tests

- Unit `tests/unit/kpi/kpi.test.ts`: scoring, medians, minimum records, exclusions,
  target overrides, role-average privacy, months in time zones, incident
  attribution (each step credited, reopenings, month boundaries), survey rounds,
  per-supervisor team credit, year summaries, CSV formula protection.
- Integration `tests/integration/kpi.test.ts`: figures from seeded history for every
  role, role averages, who sees and appraises whom, organization isolation,
  exclusions, draft/sign/freeze/acknowledge/reopen, targets, supervisor teams,
  year history, HR export.

## 10. Known limits and next steps

- "Fixed within SLA" is not measured until incident SLA targets are turned on.
- Closures are not assigned to areas, so every supervisor shares the same
  "inspections up to date" figure.
- Alarm acknowledgement uses clock time (the NOC is assumed to work round the clock).
- Incidents are timed from the audit history, which starts when this version of the
  incident workflow was installed; older incidents are not counted.
- Possible next steps: goals per person; closures by area for supervisors.
