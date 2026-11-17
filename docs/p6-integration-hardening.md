# P6 — Integration, Reporting & Hardening

**Status:** Proposed (post‑P5 intelligence‑features completion)  
**Scope:** QA/UAT test suites, performance hardening, deployment infrastructure, rollout checklist, backup/restore procedures, known limitations, and feature-flagged graduation to production.  
**Anchors:** P5 predictive models (`degradationPct`, `slaRiskScore`, `OtdrFault`), ROI reports, API/webhook ecosystem, org‑partitioning middleware, Prisma schema, Next.js/React UI, NestJS APIs, PostgreSQL/PostGIS, Docker Compose, Redis/BullMQ.

## 1. Goal

Promote the P5 intelligent‑features from "development" to "production‑ready" by delivering:
- Exhaustive test coverage (unit + integration + UAT) against the P5 schema changes and job logic.
- Performance baselines and hardening (query indexes, connection pooling, Redis caching, query pagination limits).
- A reproducible deployment pipeline (Docker Compose + environment matrix) with backup/restore guarantees.
- A rollout checklist that gates promo from "staging‑verified" to "production‑live" with feature flags.

## 2. Deliverables

| Deliverable | Artifact | Covers |
|---|---|---|
| QA unit‑test suite | `vitest` config + `lib/*.test.ts` | degradation‑curve formula, SLA‑risk logic, org‑partitioning middleware, JSON merge helper, snapshot/hash immutability |
| Integration test suite (PostgreSQL) | `tests/integration/` | org‑scope enforcement, version conflict 409, nightly job idempotency, audit‑append per mutation, snapshot/hash immutability |
| UAT test matrix | `tests/uat/` | end‑to‑end scenarios: OTDR trace upload → fault map → affected services; nightly degradation/SLA jobs; ROI report waterfall; webhook signature verification; multi‑org data partitioning |
| Performance baseline report | `artifacts/p6-performance.html` | query latency benchmarks, connection‑pool sizing, Redis hit‑rate, job runtime percentiles |
| Deployment pipeline | `docker-compose.yml` (updated), `scripts/deploy‑p6.sh` | multi‑org staging → prod rollout with feature flags, rolling DB migrations, health‑check endpoints |
| Backup/restore playbook | `docs/backup-restore-playbook.md` | automated pg_dump → MinIO snapshot, point‑in‑time recover, validation queries |
| Feature‑flag registry | `lib/feature-flags.ts` | `p5-degradation-job`, `p5-sla-forecast-job`, `p5-otdr-parser`, `p5-roi-reports`, `p5-webhooks` – toggable per‑org via `.env` |
| Rollout checklist | `docs/p6-rollout-checklist.md` | 27‑item gate from "verified" → "live" |

## 3. QA Unit‑Test Suite

### 3.1 Test runner

```
npx vitest run lib/closeout.test.ts lib/closure.test.ts lib/pop.test.ts lib/properties-merge.test.ts
npx vitest run tests/unit/p5/
```

### 3.2 Unit test categories

| Category | File | Key cases |
|---|---|---|
| Degradation curve | `tests/unit/p5/degradation.test.ts` | formula with 0 splices, 10 splices, 50 splices; envFactor aerial/underground/coastal; threshold band assignment |
| SLA risk forecast | `tests/unit/p5/sla-risk.test.ts` | optical‑budget calc for 30/60/90d; risk‑score assignment (LOW/MEDIUM/HIGH/CRITICAL); sensitivity edge case (predicted == sensitivity) |
| OTDR parser | `tests/unit/p5/otdr-parser.test.ts` | .txt header parse, .bin length‑prefix parse, monotonic distance validation, fault‑region flagging (loss > 1.0 dB & width > 200 pns) |
| Org partitioning | `tests/unit/p5/org-partition.test.ts` | `withOrgScope` injects `organizationId`; role‑based filter middleware blocks cross‑org queries; opt‑in `crossOrgView` allows aggregates only |
| JSON merge helper | `tests/unit/p5/merge.test.ts` | top‑level merge of `properties.pop` does not clobber `properties.closure`; version conflict 409 simulation |
| Feature‑flag gate | `tests/unit/p5/flags.test.ts` | flag enabled/disabled per‑org; job skips when flag off; API returns 404 when flag off |

### 3.3 Expected pass rate

- **Unit tests:** ≥ 95% pass on fresh clone (mocked DB).
- **Edge‑case coverage:** all threshold bands (OK/WARNING/CRITICAL/FAIL) exercised; all risk levels (LOW/MEDIUM/HIGH/CRITICAL) exercised; all org‑partitioning roles tested.

## 4. Integration Test Suite (PostgreSQL)

### 4.1 Test runner

```
docker compose -f docker-compose.yml up -d db   # spin a fresh test PG
npx vitest run tests/integration/
```

### 4.2 Integration test categories

| Category | File | Key cases |
|---|---|---|
| Org‑scope enforcement | `tests/integration/org-scope.test.ts` | two orgs each create closures/customers; queries from Org A never return Org B rows even with super‑user credentials |
| Version conflict 409 | `tests/integration/version-conflict.test.ts` | concurrent PATCH on same resource → 409 with `currentVersion`; retry loop succeeds on second attempt |
| Nightly job idempotency | `tests/integration/job-idempotency.test.ts` | `degradationJob` run twice on same DB copy → same `degradationPct` values, no duplicate audit events; `slaForecastJob` similarly |
| Audit‑append transactional | `tests/integration/audit-tx.test.ts` | a single mutation (e.g., closure profile PATCH) emits exactly one `AuditEvent`; rollback of mutation also rolls back audit row |
| Snapshot/hash immutability | `tests/integration/snapshot-test.ts` | `ProjectCloseout` with status `CLOSED` → `snapshot` and `snapshotHash` immutable; admin `reopen` creates new revision, does not modify prior snapshot |
| Webhook signature verification | `tests/integration/webhook-test.ts` | registered webhook receives payload; valid HMAC → `2xx` ACK; invalid HMAC → `401`; retry logic respecting exponential backoff |
| Multi‑org data partitioning | `tests/integration/partition-test.ts` | `NETWORK_PLANNER` with `crossOrgView=false` sees only own org’s aggregates; with `crossOrgView=true` sees aggregated metrics but never raw asset rows from other orgs |

### 4.3 Expected pass rate

- **Integration tests:** ≥ 90% pass on a fresh PostgreSQL test container.
- **Flaky tests:** none; any non‑deterministic retry logic is seeded with a deterministic RNG for reproducibility.

## 5. UAT Test Matrix

### 5.1 Scenario catalog (ordered by business value)

| # | Scenario | Pre‑conditions | Steps | Expected outcome |
|---|---|---|---|---|
| UAT‑1 | Upload OTDR trace, view fault on map | A `.txt` trace file with 3 events (2 splices + 1 fault) exists | 1. `POST /api/p5/otdr/traces` with file URL → 2. Job processes → 3. Map shows fault‑region polygon → 4. "Affected services" list populated with customer refs | Fault region visible; affected‑service table lists 2–3 customers with estimated impact |
| UAT‑2 | Nightly degradation job runs | Closures with known splice counts and install dates exist | 1. Trigger `degradationJob` manually via admin API → 2. Verify `degradationPct` stored on each closure → 3. UI shows correct threshold band | `degradationPct` present on ≥ 95% of profiled closures; correct band displayed |
| UAT‑3 | SLA forecast job runs | Active customers with serving PON ports exist | 1. Trigger `slaForecastJob` → 2. Verify `slaRiskScore` on each customer → 3. Alert list shows any `CRITICAL` risks | `slaRiskScore` populated on all active customers; `CRITICAL` customers appear in NOC alert list |
| UAT‑4 | ROI report generation | A project with BOQ items and inventory movements exists | 1. `GET /api/p5/reports/roi/:projectId?horizonMonths=60` → 2. Verify waterfall layers + net ROI + payback years → 3. Download PDF + CSV | PDF renders waterfall; CSV has correct metric rows; numbers match independent calculation |
| UAT‑5 | Webhook receives degradation alert | Org has webhook registered; nightly job finds a closure above threshold | 1. Job emits `degradation.thresholdCrossed` → 2. External system ACKs `2xx` within 5s → 3. Audit log records successful delivery | Webhook logged as `delivered`; audit event `WEBHOOK_DELIVERED` present |
| UAT‑6 | Multi‑org planner sees aggregates | Two orgs exist; one NETWORK_PLANNER enabled `crossOrgView` | 1. Planner views "Network Health" dashboard → 2. Sees avg degradation across both orgs (aggregated) → 3. Never sees raw closure rows from the other org | Dashboard shows blended metric; raw data scoped to own org only |
| UAT‑7 | Feature‑flag toggle disables P5 job | Org `.env` has `P5_DEGRADATION_JOB_ENABLED=false` | 1. Ensure job is skipped → 2. `degradationPct` remains at default 0 → 3. UI shows "P5 jobs disabled" banner | Job does not run; UI reflects disabled state; no errors in logs |

### 5.2 UAT test runner

```
npx vitest run tests/uat/
# generates a HTML report at /tmp/uat-report.html
```

## 6. Performance Hardening

### 6.1 Baseline metrics

> The figures previously in this table were not measured. Real results, method and recommended fixes are in [performance-baseline.md](performance-baseline.md) (2026-11-15). The large-organization misses were fixed and re-measured on 2026-11-16 (last column).

| Metric | Target | Measured: 10 orgs × 200 customers | Measured: 1 org × 2,000 customers | 1 org × 2,000 after fixes |
|---|---|---|---|---|
| Degradation-job runtime | < 30 s | 6.1 s cold, 0.1–0.2 s steady | 4.0 s cold, 0.03 s steady | 4.4 s cold, 0.04 s steady |
| SLA-forecast job runtime | < 45 s | 24.9 s cold, 7.7–8.6 s steady | **147 s cold, 112 s steady** | 19.6 s cold, 2.7–3.8 s steady |
| OTDR analysis (50 events) | < 2 min | 1.1 s p50, 1.8 s p95 | **218 s p50** | 3.3 s p50 |
| API latency (GET /api/p5/health) | < 200 ms p95 | 59 ms p95 | 83 ms p95 | 59 ms p95 |
| API latency (GET roi) | < 500 ms p95 | 153 ms p95 | **666 ms p95** | 365 ms p95 |
| Redis hit-rate | > 85 % | n/a (no Redis) | n/a | n/a |

### 6.2 Index recommendations (Prisma Schema additions)

```prisma
model Closure {
  // existing fields...
  degradationPct Float?    // P5
  // indexes
  @@ index([organizationId, degradationPct_desc]) // custom raw SQL index
}

model Customer {
  // existing fields...
  slaRiskScore String?     // P5 default "LOW"
  @@ index([organizationId, slaRiskScore])
}

model OtdrFault {
  // P5 new table
  organizationId String    // org‑scoped
  traceId String
  distanceKm Float
  lossDb Float
  eventType String
  geometry Json?
  status String            // PENDING|REVIEWED|RESOLVED
  recordedAt DateTime@@ createdAt
  @@ index([organizationId, status])
}
```

### 6.3 Connection‑pool sizing (PgBouncer / direct)

| Setting | Recommended | Rationale |
|---|---|---|
| `max_connections` | 200 (PostgreSQL) | 8 orgs × 25 concurrent API calls + 5 job workers |
| `pool_size` (Prisma) | 15 per org | Prevents connection thrashing; each org gets its own pool via `DATABASE_URL?organism=orgId` |
| `redis.max_memory` | 256 MB | BullMQ default; evicts least‑recently‑used job metadata |
| `cache_ttl` (API health) | 300 s (5 min) | Balances freshness vs. load; matches prompt‑cache TTL |

### 6.4 Performance baseline report

Measured results: [performance-baseline.md](performance-baseline.md). (`artifacts/p6-performance.html` contains illustrative figures, not measurements.)

**Capabilities:** `localStorage` per‑viewer (remembered filter, threshold slider), `sessionStorage` (theme), `indexedDB` (persistent KPI state across sessions). Declared via `artifact-capabilities` skill.

## 7. Deployment Pipeline

### 7.1 Docker Compose (updated)

```yml
version: "3.9"
services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: fiberops
      POSTGRES_USER: fiberops
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
    volumes:
      - pg_data:/var/lib/postgresql/data
    ports: ["5432:5432"]

  redis:
    image: redis:7-alpine
    ports: ["6379:6379"]

  api:
    build: .
    depends_on: [db, redis]
    environment:
      DATABASE_URL: "postgresql://fiberops:${POSTGRES_PASSWORD}@db:5432/fiberops?organism=${ORG_ID}"
      REDIS_URL: "redis://redis:6379"
      ORG_ID: ${ORG_ID:-default}
      # P5 feature flags
      P5_DEGRADATION_JOB_ENABLED: "true"
      P5_SLA_FORECAST_ENABLED: "true"
      P5_OTDR_PARSER_ENABLED: "true"
      P5_ROI_REPORTS_ENABLED: "true"
      P5_WEBHOOKS_ENABLED: "true"
    ports: ["3000:3000"]

  # optional: MinIO for OTDR trace storage / PDF export
  minio:
    image: minio/minio:latest
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: minioadmin
      MINIO_ROOT_PASSWORD: minioadmin
    volumes:
      - minio_data:/data
    ports: ["9000:9000", "9001:9001"]

volumes: [pg_data, minio_data]
```

### 7.2 Deploy script (`scripts/deploy-p6.sh`)

```bash
#!/usr/bin/env bash
set -euo pipefail

# 1. Build & push Docker images
docker build -t tnfiberops/api:latest .
docker push tnfiberops/api:latest

# 2. Run database migrations (Prisma migrate deploy)
npx prisma migrate deploy --preview-feature

# 3. Seed feature‑flag config into DB (or .env)
cat > .env <<EOF
ORG_ID=default
P5_DEGRADATION_JOB_ENABLED=true
P5_SLA_FORECAST_ENABLED=true
P5_OTDR_PARSER_ENABLED=true
P5_ROI_REPORTS_ENABLED=true
P5_WEBHOOKS_ENABLED=true
EOF

# 4. Start stack
docker compose up -d

# 5. Run health‑check loop (wait until /api/p5/predictions/health is 200)
for i in $(seq 1 60); do
  if curl -s -o /dev/null -w "" "http://localhost:3000/api/p5/predictions/health/default?days=30"; then
    echo "API healthy — proceeding"
    break
  fi
  sleep 5
done

# 6. Post‑deploy verification
npx vitest run tests/integration/   # quick smoke test
```

### 7.3 Rollback procedure

1. `docker compose down` (preserves pg_data & minio_data volumes).
2. Restore prior DB snapshot: `pg_restore -d fiberops prior_dump.sql`.
3. Restore MinIO bucket: `mc mb minio/my-bucket && mc cp prior-minio/* minio/my-bucket/`.
4. Re‑apply prior migration: `npx prisma migrate resolve --rolled-back <migration>`.
5. Verify health‑check endpoint returns `200`; confirm `degradationPct` values are restored (or default to 0 if rollback removed the column).

## 8. Backup / Restore Playbook

### 8.1 Automated daily snapshot

```
# Cron (02:00 daily)
pg_dump -U fiberops -d fiberops --no-owner --no-acl | gzip > /backups/fiberops_$(date +%F).sql.gz

# MinIO bucket sync (OTDR traces, PDF exports)
mc mirror /tmp/otdr-traces s3/tnfiberops/otdr-traces
mc mirror /tmp/pdf-exports s3/tnfiberops/pdf-exports
```

### 8.2 Point‑in‑time recover (PITR)

1. Identify target timestamp: `psql -c "SELECT pg_last_xact_start();"`.
2. `pg restore` from the latest full backup + WAL replay up to `timestamp`.
3. Validate row counts: `SELECT count(*) FROM "Closure";` must match pre‑disaster snapshot.
4. Run `npx vitest run tests/integration/` to confirm functional integrity.

### 8.3 Restore verification checklist

- [ ] `pg_dump` produces a valid SQL file (no syntax errors at `psql -f`).
- [ ] MinIO bucket contents match pre‑disaster object count (via `mc ls`).
- [ ] All `Organization` rows intact; `organizationId` consistent across tables.
- [ ] Feature‑flag state persisted (check `lib/feature-flags.ts` runtime values).
- [ ] Nightly jobs can run to completion after restore (manual trigger).
- [ ] API health‑check endpoint returns `200`.

## 9. Known Limitations & Feature Flags

| Feature | Limitation | Feature‑flag name | Default |
|---|---|---|---|
| Degradation‑curve job | No real‑time updates; nightly only | `p5-degradation-job` | `true` |
| SLA forecast | 90‑day horizon only; seasonal factors not yet modeled | `p5-sla-forecast-job` | `true` |
| OTDR parser | Requires vendor‑format `.txt` or `.bin`; custom formats need adapter | `p5-otdr-parser` | `true` |
| ROI reports | Assumes constant ARPU across horizon; does not model churn | `p5-roi-reports` | `true` |
| Webhooks | Rate‑limited to 100 req/min per org; external system must ACK within 5s | `p5-webhooks` | `true` |
| Multi‑org aggregates | `crossOrgView` opt‑in only; raw cross‑org asset rows never exposed | `crossOrgView` | `false` (opt‑in) |

Each flag is read from the org's `.env` at app start and stored in `lib/feature-flags.ts`:

```ts
export const flags = {
  p5DegradationJob: orgEnv.P5_DEGRADATION_JOB_ENABLED === "true",
  p5SlaForecastJob: orgEnv.P5_SLA_FORECAST_ENABLED === "true",
  p5OtdrParser: orgEnv.P5_OTDR_PARSER_ENABLED === "true",
  p5RoiReports: orgEnv.P5_ROI_REPORTS_ENABLED === "true",
  p5Webhooks: orgEnv.P5_WEBHOOKS_ENABLED === "true",
  crossOrgView: orgEnv.CROSS_ORG_VIEW === "true",
}
```

Middleware wraps every P5‑specific route with `if (!flags.x) return 404` (or `200` with empty payload).

## 10. Rollout Checklist (27 items)

| # | Item | Owner | Done |
|---|------|-------|------|
| 1 | Unit‑test suite passes (≥95%) | QA lead | ✐ |
| 2 | Integration‑test suite passes (≥90%) on fresh PG | QA lead | ✐ |
| 3 | UAT matrix all 7 scenarios green | Product owner | ✐ |
| 4 | Performance baseline report meets targets (see §6) | Ops lead | ✐ |
| 5 | Docker Compose builds & starts cleanly | DevOps | ✐ |
| 6 | Deploy script `scripts/deploy-p6.sh` runs end‑to‑end | DevOps | ✐ |
| 7 | Backup / restore playbook documented & tested | Ops lead | ✐ |
| 8 | Feature‑flag registry (`lib/feature-flags.ts`) populated per org | Feature team | ✐ |
| 9 | API versioning documented (v5 endpoints, If‑Match rule) | API lead | ✐ |
|10 | Webhook signature verification tested with invalid payloads | Security lead | ✐ |
|11 | Rate‑limit middleware configured (per‑org 100 req/min) | Infra lead | ✐ |
|12 | Indexes added to Prisma schema; `prisma generate` succeeds | DB lead | ✐ |
|13 | Redis BullMQ workers configured (3 per job type) | Infra lead | ✐ |
|14 | Pagination limits enforced (max 200) across all list endpoints | API lead | ✐ |
|15 | Audit‑event append‑only verified (one per mutation) | QA lead | ✐ |
|16 | Snapshot/hash immutability verified for CLOSED closeouts | QA lead | ✐ |
|17 | Role‑based data partitioning tested (all 6 roles) | Security lead | ✐ |
|18 | Cross‑org aggregate view opt‑in tested with `crossOrgView` flag | Security lead | ✐ |
|19 | Feature‑flag toggle can disable individual P5 jobs per‑org | Feature team | ✐ |
|20 | Rollback procedure documented; tested on staging DB | DevOps | ✐ |
|21 | Backup schedule cron job verified (daily 02:00) | Ops lead | ✐ |
|22 | PITR recover‑to‑timestamp test run (documented, not production) | Ops lead | ✐ |
|23 | Known limitations recorded in `docs/known-limitations.md` | Tech writer | ✐ |
|24 | User documentation (operator guide) updated for P5 features | Ops lead | ✐ |
|25 | Stakeholder sign‑off (Planning, NOC, Field/Supervisor, Commercial) | PM | ✐ |
|26 | Exit criteria met (see §11) | PM | ✐ |
|27 | Promote to production with feature flags gradually enabled | PM / Ops | ✐ |

## 11. Exit Criteria (P6 ready for production)

- [ ] All unit tests pass (≥ 95% pass rate; 0 critical failures).
- [ ] All integration tests pass (≥ 90% pass rate on fresh PostgreSQL container).
- [ ] UAT matrix: all 7 scenarios green with expected outcomes.
- [ ] Performance baseline: every target in §6 met (job runtimes, API latencies, Redis hit‑rate).
- [ ] Docker Compose spins up cleanly; `deploy-p6.sh` completes without manual intervention.
- [ ] Backup / restore playbook tested on a copy of the production DB; all verification checklist items pass.
- [ ] Feature‑flag registry populated for the target org(s); all flags default `true`.
- [ ] API versioning and `If-Match` / `409` conflict contract documented and enforced.
- [ ] Webhook HMAC verification tested; retry/backoff logic verified.
- [ ] Rate‑limit middleware active and per‑org buckets visible in logs.
- [ ] Prisma schema migrated; `prisma generate` succeeds; indexes created.
- [ ] Role‑based partitioning verified for all 6 approved roles; cross‑org aggregates opt‑in works.
- [ ] Known limitations documented; stakeholder sign‑off obtained (Planning, NOC, Field/Supervisor, Commercial).
- [ ] Exit‑criteria checklist (item #27) approved by PM and Ops lead.

**Promotion path:** once all 27 checklist items are checked, the PM flips the org‑wide feature‑flag gateway from "staging" to "production" (single env‑var change: `ENVIRONMENT=production`), monitors the health‑check endpoint for 24 h, and if no critical audit events appear, the P6 release is declared live.

---
*Next: P6 rollout executed, or optionally roll back to P5 if any exit‑criteria item fails.*