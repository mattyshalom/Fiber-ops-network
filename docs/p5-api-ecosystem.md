# P5 — API & Webhook Ecosystem

**Status:** Draft (P5 design review)  
**Purpose:** Define the REST endpoint matrix, signed‑webhook spec, and tenant‑isolation rules that enable external systems (CRM, billing, provisioning) to integrate with TN‑FiberOPs.

## 1. REST Endpoint Matrix (org‑scoped, versioned)

All endpoints inherit org‑scoping from the session `organizationId`. Pagination: `?page&limit` (default 50, max 200). Versioned mutations return `409` on conflict.

### 1.1 Health‑Prediction Endpoints

| Method | Path | Auth | Query/Body | Response |
|--------|------|------|------------|----------|
| `GET` | `/api/p5/predictions/health/:orgId` | session | `?days=30&threshold=70` | `{ degradationPctByPon: { [ponId]: number } }` |
| `GET` | `/api/p5/predictions/sla/:orgId` | session | `?horizonDays=90` | `{ slaRiskScores: { [customerId]: "LOW"|"MEDIUM"|"HIGH"|"CRITICAL"} }` |

### 1.2 OTDR Trace Endpoints

| Method | Path | Auth | Body | Response |
|--------|------|------|------|----------|
| `POST` | `/api/p5/otdr/traces` | session | `{ traceFileUrl, organizationId }` | `{ traceId, status: "UPLOADING"|"PARSED"|"ERROR", error? }` |
| `GET` | `/api/p5/otdr/traces/:traceId` | session | — | `{ traceId, status, events: [{eventType, distanceM, lossDb, fiberType}], geometry? }` |
| `POST` | `/api/p5/otdr/faults/:traceId/review` | `canManagePop` | `{ status: "RESOLVED", reviewedBy, note? }` | `{ faultId, status }` |

### 1.3 ROI‑Report Endpoints

| Method | Path | Auth | Body | Response |
|--------|------|------|------|----------|
| `GET` | `/api/p5/reports/roi/:projectId` | `canEditTopology` | `{ horizonMonths=60 }` | See `p5-sales-reports.md` response schema |
| `GET` | `/api/p5/reports/roi/waterfall/:projectId` | `canEditTopology` | — | `{ layers: [{label, amount₋ngn}] }` |

### 1.4 Webhook Management Endpoints

| Method | Path | Auth | Body | Response |
|--------|------|------|------|----------|
| `POST` | `/api/p5/webhooks/register` | admin | `{ url, events: ["degradation.thresholdCrossed","sla.riskElevated","otdr.faultDetected","project.closeoutReady"], secret? }` | `{ webhookId, status: "ACTIVE", secretHash }` |
| `GET` | `/api/p5/webhooks/list/:orgId` | session | — | `{ webhooks: [{webhookId, url, events, active, createdAt}] }` |
| `POST` | `/api/p5/webhooks/unregister` | admin | `{ webhookId }` | `{ success: true }` |

## 2. Signed Webhook Spec

### 2.1 Events (org‑scoped)

| Event | Trigger | Minimum Payload |
|-------|---------|-----------------|
| `degradation.thresholdCrossed` | Nightly job finds `degradationPct >= threshold` (configurable per org) | `{ event, organizationId, data: { closureId, degradationPct, threshold }, timestamp, signature }` |
| `sla.riskElevated` | SLA forecast job upgrades a customer risk from LOW→MEDIUM or MEDIUM→HIGH or HIGH→CRITICAL | `{ event, organizationId, data: { customerId, oldRisk, newRisk, forecastDays }, timestamp, signature }` |
| `otdr.faultDetected` | `otdrParseJob` completes; fault‑region events parsed | `{ event, organizationId, data: { traceId, faultCount, geometry }, timestamp, signature }` |
| `project.closeoutReady` | Project closeout initiation; all gates resolved + sign‑offs present | `{ event, organizationId, data: { projectId, closeoutId }, timestamp, signature }` |

### 2.2 Signature Verification

- Each webhook delivery includes an `X‑Signature` header: `HMAC‑SHA256(secret, body)`.
- The `secret` is shared at registration time (rotated quarterly via admin UI).
- Verification step (server‑side, before processing):
  1. Extract `body` (raw POST payload) and `X‑Signature`.
  2. Compute `expected = HMAC‑SHA256(secret, body)`.
  3. `expected === X‑Signature` → proceed; else `401 Unauthorized`.

### 2.3 Retry & Idempotency

- Webhook sender (external system) must `POST` to the registered URL; our platform **does not** push — the external system pulls via these endpoints.
- If the external system does not ACK (`2xx`) within 5 seconds, we **retry** with exponential backoff (5s, 15s, 45s, 2min, 10min). After 5 total attempts we mark the webhook as `failed` and emit an `AuditEvent` `{action: "WEBHOOK_FAILED", ...}`.
- The receiver (external system) must be idempotent: duplicate deliveries with the same `event + timestamp` combination must not create duplicate records.

### 2.4 Example Delivery

```
POST https://crm.example.com/webhooks/tn-fiberops
Content-Type: application/json
X-Signature: 9b8d... (HMAC‑SHA256)

{
  "event": "degradation.thresholdCrossed",
  "organizationId": "org-0142",
  "data": {
    "closureId": "c-033",
    "degradationPct": 93,
    "threshold": 90
  },
  "timestamp": "2026-11-12T02:15:00Z",
  "signature": "9b8d4f6e..."
}
```

## 3. Rate‑Limit & Tenant Isolation

| Scope | Default Limit | Configurable By |
|-------|---------------|-----------------|
| Per‑org bucket | 100 req/min | `org_settings.webhook_rate_limit` (env var) |
| Per‑endpoint | 20 req/min per API key | platform admin |
| Global burst | 30 req/5s | hard cap, cannot be raised |

- All `/api/p5/...` endpoints are wrapped in middleware `withOrgScope` that injects `WHERE organizationId = $currentOrg` into every Prisma query.
- Cross‑org data leakage is impossible at the DB level; the middleware is enforced in every route handler.

## 4. API Versioning

- URLs carry a `v` segment: `/api/v5/p5/...` (current).
- Mutations accept `version` in body or `If-Match` header; mismatch → `409 Conflict` with `{error, code: "VERSION_CONFLICT", currentVersion}`.
- Read endpoints always return the latest version; no explicit version param needed.
- Deprecation policy: `v4` endpoints remain functional for 12 months after `v5` launch; then sunset with 30‑day notice.

## 5. Confirmed Decisions (P5 Draft)

- **Endpoint matrix:** health, SLA, OTDR traces, ROI reports, webhook registration — all org‑scoped, versioned.
- **Webhook model:** pull‑based (external system calls our endpoints); HMAC‑SHA256 signature verification; retry with exponential backoff.
- **Events:** `degradation.thresholdCrossed`, `sla.riskElevated`, `otdr.faultDetected`, `project.closeoutReady`.
- **Rate‑limit:** per‑org bucket (default 100 req/min); hard global burst cap.
- **Tenant isolation:** `withOrgScope` middleware on every Prisma query; no cross‑org data possible.
- **Versioning:** `If-Match` / body `version`; `409` on mismatch; read endpoints return latest.

## 6. Migration / Backfill (P5 → P6)

1. **Schema additions:**
   - `webhook_subscriptions` table (orgId, url, secretHash, events JSON, active Bool, createdAt).
   - `api_audit_log` table (orgId, endpoint, method, requestId, responseStatus, responseTimeMs, createdAt) — for rate‑limit forensics.

2. **Idempotent backfill** (run on DB copy):
   - `npx tsx scripts/backfill-p5-webhooks.ts` — register a default webhook URL per org (configured via `.env`: `DEFAULT_WEBHOOK_URL=https://crm.example.com/webhooks/tn-fiberops`).
   - `npx tsx scripts/backfill-p5-api-audit.ts` — no-op (audit log is write‑only from code forward).

3. **Verification queries:**
   - `SELECT count(*) FROM "WebhookSubscription" WHERE active = true;` (expect 1 per org).
   - `SELECT count(*) FROM "ApiAuditLog";` (expect 0, as this is forward‑moving only).

4. **Rollback:** drop `webhook_subscriptions` / `api_audit_log` tables; restore DB backup; backfill scripts are additive only.

---
*Next: P6 — Integration, reporting, and hardening (QA/UAT/rollout).*