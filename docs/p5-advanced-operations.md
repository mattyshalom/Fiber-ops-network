# P5 — Advanced Operations & Intelligence

**Status:** Proposed (post‑P4 scale‑readiness review)  
**Scope:** Predictive analytics, automated fault localization, performance at scale, API extensibility, multi‑org intelligence, and operational automation.  
**Anchors:** Phase 4 closeout & monitoring foundations, `AuditEvent`, `ProjectCloseout`, `ClosureInspection`, `InventoryMovement`, Prisma models, Next.js/React UI, NestJS APIs, PostgreSQL/PostGIS.

## 1. Goal

Equip the platform with **proactive, intelligence‑driven operations** so operators can anticipate degradation, automate routine diagnostics, and scale confidently across many organizations and assets.

- Predict fiber‑plant health before failures become outages.
- Surface actionable insights from OTDR traces, telemetry, and splice data.
- Deliver ROI‑projected reports that close the loop between design, build, and sell.
- Expose a plug‑and‑play API/webhook ecosystem for external systems (CRM, billing, provisioning).
- Maintain strict multi‑org data partitioning as the fleet grows.

## 2. Deliverables

| Deliverable | Artifact | Covers |
|---|---|---|
| Predictive health analytics | `p5-prediction-models.md` | Degradation curves, SLA breach forecasts, OTDR fault maps |
| Automated fault‑localization UI | `app/fault-localization-panel.tsx` | OTDR trace upload → fault-region highlighting → affected‑service report |
| ROI‑projected sales reports | `p5-sales-reports.md` | Capacity‑take‑up forecasts, revenue projections, construction‑cost vs‑revenue waterfall |
| API & webhook ecosystem | `p5-api-ecosystem.md` | REST endpoints, signed webhook specs, tenant‑scoped auth, rate‑limit profiles |
| Advanced dashboards & KPI tiles | `artifacts/p5-dashboard.html` | Live SLA heatmap, degradation trends, capacity utilization, predictive alerts |
| Multi‑org data‑partitioning refactor | `lib/org-partitioning.ts` | Org‑scoped query middleware, role‑based data filters, cross‑org visibility rules |

## 3. Predictive Health Analytics

### 3.1 Degradation curves

- **Model:** Exponential‑decay + step‑function splices + splitter‑loss drift.
- **Inputs per strand:**
  - Installed‑at date & splice count (from `FiberConnection`).
  - Measured optical length vs. nominal (from OTDR traces or loss‑budget records).
  - Environmental flags (aerial vs. underground, climate zone, bend‑radius alerts).
- **Output:** `degradationPct` (0–100) per PON port, refreshed nightly via Redis‑BullMQ job.
- **Thresholds:** `WARNING >= 70%`, `CRITICAL >= 90%`, `FAIL >= 98%`.

### 3.2 SLA breach forecast

- **Model:** `receiveLevel - (transmitterPower + spliceLoss + connectorLoss + splitterLoss) < receiverSensitivity`.
- **Predict horizon:** 30 / 60 / 90 days forward, recomputed nightly.
- **Output:** Per‑customer SLA risk score (`LOW`/`MEDIUM`/`HIGH`/`CRITICAL`) displayed in the customer‑detail drawer.

### 3.3 Nightly jobs (BullMQ)

| Job | Input | Output |
|---|---|---|
| `degradationJob` | `ClosureInspection` rows + `FiberConnection` aggregates | `degradationPct` stored on closure profile |
| `slaForecastJob` | `Customer` records + `OpticalBudget` fixtures | SLA risk scores, alert list |
| `otdrParseJob` | Uploaded `.txt`/`.bin` OTDR traces | Parsed splice/event table, fault‑region geometry |

## 4. Automated Fault Localization

### 4.1 OTDR trace upload

- **UI:** Drag‑and‑drop or `POST /api/otdr/traces` → stores trace in MinIO, triggers `otdrParseJob`.
- **Format:** Vendor‑specific `.txt` (IOLITEST‑compatible) or `.bin`; schema‑validated on ingest.
- **Output:** Table of events `{eventType, distance, loss, fiberType}`; fault‑region highlighted on map.

### 4.2 Fault‑region → affected services

- Traverse `FiberConnection` graph from the fault point using documented `bidirectional path tracing`.
- Report: `potentiallyAffectedServices` (customers, backbone links), `estimatedOutageDuration`, `recommendedNextActions`.

### 4.3 Printable splice‑diagram export

- **Export:** SVG/PNG of the spliced strand with loss annotations, fault markers, and “affected‑service” call‑outs.
- **Use case:** NOC hand‑off, customer communication, as‑built documentation.

## 5. ROI‑Projected Sales Reports

### 5.1 Capacity‑take‑up forecast

- **Assumptions:** demand growth rate per region (configurable), take‑up % of “homes passed”, average ARPU (₦/month), construction cost per km.
- **Formula:** `projectedRevenue = homesPassed * takeUpPct * ARPU * monthsRemainingInHorizon`.
- **Output:** Table showing `planned vs. projected`, `variance %`, `paybackPeriod` (years).

### 5.2 Construction‑cost vs‑revenue waterfall

| Layer | Description |
|---|---|
| **Cable & stranded materials** | drum‑length cost, tube/closure hardware |
| **Labor & equipment** | splicing crews, ODF termination, OTDR testing |
| **Permits & rights‑of‑way** | admin fees, legal, survey |
| **Contingency** | 10% of total (configurable) |
| **Revenue** | take‑up forecast × ARPU × horizon |
| **Net ROI** | revenue − totalCost, IRR over 5‑yr horizon |

### 5.3 Export

- PDF + printable connection‑diagram snapshot.
- CSV of metric rows for downstream BI tools.

## 6. API & Webhook Ecosystem

### 6.1 REST endpoint matrix (org‑scoped, versioned)

| Method | Path | Auth | Body | Returns |
|---|---|---|---|---|
| `GET` | `/api/p5/predictions/health/:orgId` | session | `?days=30&threshold=70` | `{degradationPctByPon}` |
| `GET` | `/api/p5/sla/forecast/:orgId` | session | `?horizonDays=90` | `{slaRiskScoresByCustomer}` |
| `POST` | `/api/p5/otdr/traces` | session | `{traceFileUrl, organizationId}` | `{traceId, status}` |
| `GET` | `/api/p5/reports/roi/:projectId` | `canEditTopology` | `{horizonMonths=60}` | `{waterfallMetrics}` |
| `POST` | `/api/p5/webhooks/register` | admin | `{url, events, secret}` | `{webhookId, status}` |

### 6.2 Signed webhook spec

- **Events:** `degradation.thresholdCrossed`, `sla.riskElevated`, `otdr.faultDetected`, `project.closeoutReady`.
- **Payload minimum:** `{event, organizationId, data, timestamp, signature}`.
- **Verification:** HMAC‑SHA256 with per‑org secret rotated quarterly.

### 6.3 Rate‑limit & tenant isolation

- Per‑org bucket (default 100 req/min, configurable).
- Org‑scoped query middleware ensures no cross‑org data leakage.

## 7. Advanced Dashboards & KPI Tiles (Artifact)

Published artifact at `artifacts/p5-dashboard.html` — see the rendered page for the live view.

**Capabilities:** `localStorage` per‑viewer (remembered tab, filter, alert window), `sessionStorage` (theme), `indexedDB` (persistent KPI state across sessions). Declared via `artifact-capabilities` skill.

## 8. Multi‑Org Data‑Partitioning Refactor

### 8.1 Org‑scoped query middleware (`lib/org-partitioning.ts`)

```ts
// Example: ensure every SELECT adds WHERE organizationId = $currentOrg
export function withOrgScope<T>(query: Prisma.SelectMany<T>): Prisma.SelectMany<T> {
  return query.where({ organizationId: session.organizationId })
}
```

### 8.2 Role‑based data filters

| Role | Visible orgs | Edit scope |
|---|---|---|
| `PLATFORM_ADMIN` | All | All |
| `ORG_ADMIN` | Own org only | Own org |
| `NETWORK_PLANNER` | Own org + child regions (if configured) | Own org |
| `NOC_ENGINEER` | Own org only | Own org |
| `ENGINEER` | Own org only | Own org (topology only) |
| `CUSTOMER_SUPPORT` | Own org customers only | Read‑only |

### 8.3 Cross‑org visibility (opt‑in)

- `NETWORK_PLANNER` may enable `crossOrgView` flag to see aggregate metrics (degradation avg, capacity totals) across child regions — never raw asset rows.

## 9. Migration / Backfill Strategy (P5 → P6)

1. **Additive schema changes** (nullable, defaults):
   - `closures.degradationPct Float` (default 0).
   - `customers.slaRiskScore String` (`LOW`/`MEDIUM`/`HIGH`/`CRITICAL`), default `LOW`.
   - `predictions_job` table (run_id, jobType, status, startedAt, completedAt, error?).
   - `webhook_subscriptions` table (orgId, url, secretHash, events, active, createdAt).
   - Indexes: `closures.orgId + degradationPct DESC`, `customers.orgId + slaRiskScore`.

2. **Idempotent backfill** (run on DB copy first):
   - `npx tsx scripts/backfill-p5-degradation.ts` — compute `degradationPct` from existing splice/OTDR data; skip already‑profiled closures.
   - `npx tsx scripts/backfill-p5-sla.ts` — evaluate SLA risk from existing optical‑budget records; set `slaRiskScore`.
   - `npx tsx scripts/backfill-p5-webhooks.ts` — register default webhook URLs for each org (configured via `.env`).

3. **Verification queries:**
   - `SELECT count(*) FROM "Closure" WHERE degradationPct IS NULL;` (expect 0 after backfill).
   - `SELECT count(*) FROM "Customer" WHERE slaRiskScore IS NULL;` (expect 0).
   - `SELECT count(*) FROM "WebhookSubscription" WHERE active = true;` (expect 1 per org).

4. **Rollback:**
   - Drop added columns/indexes (data loss for those columns only); restore DB backup for full rollback.
   - Backfill scripts are additive only — delete rows/keys created, test on copy.

## 10. Test Plan (approved / draft)

- **Unit:** degradation‑curve formula, SLA‑risk logic, OTDR‑trace parser, webhook‑signature verification, org‑partitioning middleware.
- **Integration (PostgreSQL):** org‑scope enforcement, version conflict 409, nightly job idempotency, audit‑append per mutation, snapshot/hash immutability.
- **Regression:** existing asset CRUD/map/topology, project CRUD/revisions/approvals/BOQ, inventory linkage/movements/reservations, POP/closeout flows unchanged.
- **UAT scenarios:**
  1. Upload OTDR trace → fault region appears on map → affected‑service list populated.
  2. Nightly job runs → `degradationPct` updates on closures with > 5 splices.
  3. SLA forecast → HIGH risk customer appears in alert list with correct forecast window.
  4. ROI report → waterfall metrics match manually computed values from test‑project data.
  5. Webhook receives `degradation.thresholdCrossed` payload with valid HMAC signature.
  6. Multi‑org planner sees aggregate metrics without raw asset rows leaking between orgs.

## 11. Confirmed Decisions (P5 Draft)

- **Degradation model:** exponential‑decay + splice count + environmental flags; nightly recompute.
- **SLA forecast:** optical‑budget comparison forward-looking; per‑customer risk score.
- **OTDR trace ingestion:** vendor‑format validated; fault‑region → graph traversal → affected services.
- **ROI report:** take‑up forecast × ARPU × horizon; 5‑yr IRR output; PDF + CSV export.
- **Webhook events:** `degradation.thresholdCrossed`, `sla.riskElevated`, `otdr.faultDetected`, `project.closeoutReady`; HMAC‑SHA256 verification.
- **Org partitioning:** additive middleware; role‑based visibility; opt‑in cross‑org aggregate view.
- **Dashboard:** `localStorage` per‑viewer state; `artifact-capabilities` declared.

## 12. Exit Criteria (P5 ready for P6)

- [ ] Predictive health jobs run nightly without errors; `degradationPct` present on ≥ 95% of profiled closures.
- [ ] SLA risk scores populated on all active customers; forecast horizon configurable (30/60/90 days).
- [ ] OTDR trace upload → fault‑region on map in ≤ 2 minutes; affected‑service traversal is idempotent.
- [ ] ROI report waterfall matches independent calculation for at least 3 test projects.
- [ ] Webhook endpoint receives and verifies at least 2 event types with valid signatures.
- [ ] Org‑partitioning middleware blocks all cross‑org data leakage in integration tests.
- [ ] Dashboard loads, remembers last‑viewed tab/filter via `localStorage`, renders in both light and dark themes.
- [ ] All unit/integration tests pass on a fresh PostgreSQL test DB; regression suite green.
- [ ] Stakeholder review completed (Planning, NOC, Field/Supervisor, Inventory/Commercial).
- [ ] Decisions confirmed for all proposed items above.

---
*Next: P6 — Integration, reporting, and hardening (QA/UAT/rollout).*