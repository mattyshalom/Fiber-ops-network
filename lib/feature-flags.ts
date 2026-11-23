/**
 * Feature-flag registry for P5 intelligent features.
 *
 * Each flag is read from the org's .env at app start and persists for the
 * lifetime of that process.  Routes that depend on a P5 feature wrap their
 * handler with `if (!flags.x) return 404` (or return an empty payload) so
 * that orgs can opt-in gradually.
 *
 * Flags are stored per‑org because different organizations may want to
 * enable/degrade features at different paces (e.g. a pilot vs. full rollout).
 */

// ---------------------------------------------------------------------------
// Helper: read a boolean env var with a safe default
// ---------------------------------------------------------------------------
function envBool(name: string, fallback: boolean): boolean {
  const val = process.env[name];
  if (val === undefined) return fallback;
  return val.trim().toLowerCase() === 'true';
}

// ---------------------------------------------------------------------------
// Org‑scoped flags — in a real deployment these would be read from a DB
// or a per‑org .env.  Here we fall back to global env vars so the app
// start‑up works without a DB connection for each org.
// ---------------------------------------------------------------------------
export const flags = {
  // P5: Degradation‑curve nightly job
  p5DegradationJob: envBool('P5_DEGRADATION_JOB_ENABLED', false),

  // P5: SLA forecast nightly job
  p5SlaForecastJob: envBool('P5_SLA_FORECAST_ENABLED', false),

  // P5: OTDR trace parser / fault‑region job
  p5OtdrParser: envBool('P5_OTDR_PARSER_ENABLED', false),

  // P5: ROI‑projected sales reports
  p5RoiReports: envBool('P5_ROI_REPORTS_ENABLED', false),

  // P5: Webhook ecosystem (HMAC verification, registered endpoints)
  p5Webhooks: envBool('P5_WEBHOOKS_ENABLED', false),

  // P7: network monitoring of active equipment (docs/p7-nms.md)
  nms: envBool('NMS_ENABLED', false),

  // P8: team chat (docs/p8-chat.md)
  chat: envBool('CHAT_ENABLED', false),

  // Staff KPIs and monthly appraisals (docs/kpi.md)
  kpi: envBool('KPI_ENABLED', false),

  // P9: subscribers, RADIUS and prepaid billing (docs/p9-billing.md)
  billing: envBool('BILLING_ENABLED', false),
};

// ---------------------------------------------------------------------------
// Convenience: check a flag by string key (for dynamic code paths)
// ---------------------------------------------------------------------------
export function has(flag: keyof typeof flags): boolean {
  return flags[flag];
}

// ---------------------------------------------------------------------------
// Org‑level override (optional — some deployments store flags in Redis or
// a per‑org DB table.  This stub always returns the global value.
// ---------------------------------------------------------------------------
export function setOrgFlags(orgFlags: Partial<typeof flags>): void {
  // TODO: persist to org‑scoped store; for now a no‑op.
}