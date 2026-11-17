import type { Sample } from "@/lib/kpi/catalog";

/**
 * Who gets credit for what (pure; unit-tested). Input is each record's history
 * from the audit log, so a record handled by several people credits each for
 * their own step, and a reopened incident counts against the fix that failed.
 */

export type HistoryEvent = { entityId: string; action: string; actorId: string | null; at: Date };
export type Range = { start: Date; end: Date };
type Ctx = { range: Range; minutes: (from: Date, to: Date) => number };

const inRange = (at: Date, { start, end }: Range) => at >= start && at < end;

/**
 * Incident workflow (app/api/incidents/[id]/route.ts):
 * reported → SENT_TO_NOC (support) → SENT_TO_ENGINEERING (NOC) → ACKNOWLEDGED → ENGINEER_RESOLVED (engineer)
 *                                  ↘ NOC_RESOLVED (NOC)
 * then support contacts the customer: CUSTOMER_CONTACT_LOGGED / CUSTOMER_CONFIRMED / CLOSED_BY_CUSTOMER_CONFIRMATION,
 * or REOPENED when service is still down (a new round starts).
 */
export function incidentSamples(
  incidents: Array<{ id: string; severity: string; createdAt: Date; label: string }>,
  events: HistoryEvent[],
  ctx: Ctx & { slaTargetMinutes: (severity: string) => number | null; supervisorsOf: (engineerId: string) => string[] },
): Sample[] {
  const out: Sample[] = [];
  const byIncident = new Map<string, HistoryEvent[]>();
  for (const e of events) byIncident.set(e.entityId, [...(byIncident.get(e.entityId) ?? []), e]);

  for (const incident of incidents) {
    const history = (byIncident.get(incident.id) ?? []).slice().sort((a, b) => a.at.getTime() - b.at.getTime());
    const add = (metric: string, userId: string | null, at: Date, value: number) => {
      if (userId && inRange(at, ctx.range)) out.push({ metric, userId, entityType: "Incident", entityId: incident.id, label: incident.label, at: at.toISOString(), value });
    };
    let roundStart = incident.createdAt;
    let atNoc: Date | null = null;
    let atEngineering: Date | null = null;
    let awaitingContact: Date | null = null;
    // Fixes whose outcome is known only later: a reopening marks the latest one as failed.
    type Fix = { metric: "eng.ftf" | "noc.ftf"; userId: string; at: Date; held: boolean; sla: boolean | null };
    const fixes: Fix[] = [];

    for (const e of history) {
      switch (e.action) {
        case "INCIDENT_SENT_TO_NOC":
          add("cs.triage", e.actorId, e.at, ctx.minutes(roundStart, e.at));
          atNoc = e.at;
          break;
        case "INCIDENT_SENT_TO_ENGINEERING":
          add("noc.dispatch", e.actorId, e.at, ctx.minutes(atNoc ?? roundStart, e.at));
          add("noc.handled", e.actorId, e.at, 1);
          atEngineering = e.at;
          break;
        case "INCIDENT_NOC_RESOLVED":
          add("noc.dispatch", e.actorId, e.at, ctx.minutes(atNoc ?? roundStart, e.at));
          add("noc.handled", e.actorId, e.at, 1);
          if (e.actorId) fixes.push({ metric: "noc.ftf", userId: e.actorId, at: e.at, held: true, sla: null });
          awaitingContact = e.at;
          break;
        case "INCIDENT_ACKNOWLEDGED":
          if (atEngineering) add("eng.ack", e.actorId, e.at, ctx.minutes(atEngineering, e.at));
          break;
        case "INCIDENT_ENGINEER_RESOLVED": {
          add("eng.resolved", e.actorId, e.at, 1);
          const target = ctx.slaTargetMinutes(incident.severity);
          const sla = target === null ? null : ctx.minutes(atEngineering ?? roundStart, e.at) <= target;
          if (e.actorId) fixes.push({ metric: "eng.ftf", userId: e.actorId, at: e.at, held: true, sla });
          awaitingContact = e.at;
          break;
        }
        case "INCIDENT_REOPENED":
          if (fixes.length) fixes[fixes.length - 1].held = false;
          roundStart = e.at;
          atNoc = null;
          atEngineering = null;
          awaitingContact = null;
          break;
        case "INCIDENT_CUSTOMER_CONTACT_LOGGED":
        case "INCIDENT_CUSTOMER_CONFIRMED":
        case "INCIDENT_CLOSED_BY_CUSTOMER_CONFIRMATION":
          if (awaitingContact) { add("cs.confirm", e.actorId, e.at, ctx.minutes(awaitingContact, e.at)); awaitingContact = null; }
          add("cs.contacts", e.actorId, e.at, 1);
          if (e.action === "INCIDENT_CLOSED_BY_CUSTOMER_CONFIRMATION") add("cs.closed", e.actorId, e.at, 1);
          break;
      }
    }
    for (const fix of fixes) {
      add(fix.metric, fix.userId, fix.at, fix.held ? 1 : 0);
      if (fix.metric === "eng.ftf") {
        if (fix.sla !== null) add("eng.sla", fix.userId, fix.at, fix.sla ? 1 : 0);
        // Field supervisors answer for their team's outcomes.
        for (const supervisor of ctx.supervisorsOf(fix.userId)) {
          add("sup.team_ftf", supervisor, fix.at, fix.held ? 1 : 0);
          if (fix.sla !== null) add("sup.team_sla", supervisor, fix.at, fix.sla ? 1 : 0);
        }
      }
    }
  }
  return out;
}

/** Surveys: SUBMITTED by the surveyor, then VERIFIED or NEEDS_ATTENTION by a reviewer (possibly several rounds). */
export function surveySamples(surveys: Array<{ id: string; label: string }>, events: HistoryEvent[], ctx: Ctx): Sample[] {
  const out: Sample[] = [];
  const label = new Map(surveys.map((s) => [s.id, s.label]));
  const byId = new Map<string, HistoryEvent[]>();
  for (const e of events) byId.set(e.entityId, [...(byId.get(e.entityId) ?? []), e]);
  for (const [id, history] of byId) {
    const add = (metric: string, userId: string | null, at: Date, value: number) => {
      if (userId && inRange(at, ctx.range)) out.push({ metric, userId, entityType: "AssetSurvey", entityId: id, label: label.get(id) ?? "Survey", at: at.toISOString(), value });
    };
    let submitted: HistoryEvent | null = null;
    for (const e of history.slice().sort((a, b) => a.at.getTime() - b.at.getTime())) {
      if (e.action === "SURVEY_SUBMITTED") { submitted = e; add("eng.surveys", e.actorId, e.at, 1); continue; }
      if ((e.action === "SURVEY_VERIFIED" || e.action === "SURVEY_NEEDS_ATTENTION") && submitted) {
        add("review.time", e.actorId, e.at, ctx.minutes(submitted.at, e.at));
        add("review.count", e.actorId, e.at, 1);
        // Credited to the surveyor in the month it was reviewed.
        if (submitted.actorId !== e.actorId) add("eng.survey_quality", submitted.actorId, e.at, e.action === "SURVEY_VERIFIED" ? 1 : 0);
        submitted = null;
      }
    }
  }
  return out;
}
