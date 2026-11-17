# P6 Rollout Checklist

**Status:** Draft (for stakeholder sign‑off)  
**Purpose:** 27‑item gate from "verified" → "production‑live" for P5 intelligent features.  
**Owner:** PM / Ops lead  
**Promotion path:** Once all items are checked, the PM flips the org‑wide feature‑flag gateway from "staging" to "production" (`ENVIRONMENT=production`), monitors health‑checks for 24 h, and declares the P6 release live if no critical audit events appear.

| # | Item | Description | Done |
|---|------|-------------|------|
| 1 | Unit‑test suite passes | ≥ 95% pass rate; 0 critical failures in `tests/unit/p5/` | |
| 2 | Integration‑test suite passes | ≥ 90% pass rate on fresh PostgreSQL container; org‑scope, version‑conflict, job idempotency, audit‑tx, snapshot immutability, webhook verification, data partitioning | |
| 3 | UAT matrix all green | All 7 scenarios (OTDR trace → fault map; nightly degradation/SLA; ROI report; webhook verification; multi‑org aggregates) produce expected outcomes | |
| 4 | Performance baseline meets targets | All targets in §6 satisfied: degradation job < 30s, SLA forecast < 45s, OTDR parse < 2 min, API health p95 < 200ms, API ROI p95 < 500ms, Redis hit‑rate > 85%, pgBouncer util < 70% | |
| 5 | Docker Compose builds & starts cleanly | `docker compose up -d` brings up db, redis, api without errors; env vars loaded | |
| 6 | Deploy script runs end‑to‑end | `scripts/deploy-p6.sh` completes: build → migrate → start → health‑check → smoke test, no manual intervention | |
| 7 | Backup / restore playbook tested | Daily `pg_dump` + MinIO sync verified; PITR recover‑to‑timestamp test on copy DB; all 22 verification checklist items pass | |
| 8 | Feature‑flag registry populated | `lib/feature-flags.ts` has all 6 P5 flags + `crossOrgView`; org `.env` files reflect defaults (`true`) | |
| 9 | API versioning documented | v5 endpoints listed; `If‑Match` / `409` conflict contract enforced in route handlers | |
|10 | Webhook HMAC verification tested | Invalid payloads return `401`; valid payloads ACK with `2xx`; retry/backoff logic verified with 5 attempts + exponential delay | |
|11 | Rate‑limit middleware active | Per‑org bucket (default 100 req/min) visible in logs; global burst cap (30 req/5s) enforced | |
|12 | Prisma schema migrated | `prisma generate` succeeds (or manual client build via `npx next build` workaround); indexes created on `Closure.degradationPct`, `Customer.slaRiskScore`, `OtdrFault.organizationId` | |
|13 | Role‑based partitioning verified | All 6 approved roles (`PLATFORM_ADMIN`, `ORG_ADMIN`, `NETWORK_PLANNER`, `NOC_ENGINEER`, `ENGINEER`, `CUSTOMER_SUPPORT`) tested; cross‑org aggregates opt‑in (`crossOrgView` flag) works correctly | |
|14 | Cross‑org aggregate view opt‑in tested | With `crossOrgView=true`, NETWORK_PLANNER sees avg degradation/capacity totals across child regions; never sees raw asset rows from other orgs | |
|15 | Feature‑flag toggle can disable individual P5 jobs per‑org | Org `.env` `P5_DEGRADATION_JOB_ENABLED=false` etc.; UI reflects disabled state; jobs skip when flag off; no errors in logs | |
|16 | Rollback procedure documented | `docker compose down` + `pg_restore` + MinIO restore steps recorded; tested on staging DB; verification checklist (22 items) passes | |
|17 | Backup schedule cron verified | Daily `pg_dump` at 02:00; MinIO mirror runs; retention policy confirmed | |
|18 | PITR recover‑to‑timestamp test run | Documented test on a copy of production DB; able to replay WAL to a target timestamp; row counts match pre‑test snapshot | |
|19 | Known limitations recorded | `docs/known-limitations.md` lists all 6 limitations (degradation nightly only, SLA 90‑day horizon, OTDR format dependency, ROI constant‑ARPU assumption, webhook ACK 5‑s window, cross‑org opt‑in only) | |
|20 | User documentation updated | Operator guide updated for P5 features (degradation panels, SLA risk dashboard, OTDR trace upload, ROI report export, webhook config) | |
|21 | Stakeholder sign‑off obtained | Planning, NOC, Field/Supervisor, Commercial all approve the P6 exit criteria | |
|22 | Exit criteria checklist (item #22 in P6 doc) approved | PM and Ops lead sign‑off on all 11 exit‑criteria gates (tests, performance, deploy, backup, flags, API contracts, rate‑limit, indexes, partitioning, limitations, stakeholder sign‑off) | |
|23 | Promote to production with gradual feature-flag enablement | PM sets `ENVIRONMENT=production`; monitors health‑check `/api/p5/predictions/health` for 24 h; if no critical audit events, declares P6 live | |
|24 | Post‑promotion monitoring plan | 7‑day watch list: job error rates, webhook failure count, rate‑limit alerts, feature‑flag state changes, DB connection pool growth, Redis memory growth, audit‑event spikes | |
|25 | Rollback trigger criteria | If any of the following occur within 24 h of promotion: critical audit event, webhook ACK failure > 5%, Redis hit‑rate drop < 80%, connection pool util > 85%, job error rate > 5%, revert `ENVIRONMENT` to `staging` and run rollback procedure | |
|26 | Lessons‑learned documented | Post‑mortem notes captured if any issues arise during promotion; added to `docs/lessons-learned.md` for future releases | |
|27 | Final sign‑off | PM signs off that all 27 checklist items are complete and the promotion criteria (item #23) have been met. | |

---
*Promotion path:* Once all 27 items are checked, the PM flips the org‑wide feature‑flag gateway from "staging" to "production" (single env‑var change: `ENVIRONMENT=production`), monitors the health‑check endpoint for 24 h, and if no critical audit events appear, the P6 release is declared live.

*Rollback trigger:* If any of the criteria in item #25 occur within 24 h of promotion, revert `ENVIRONMENT` to `staging` and run the rollback procedure (restore DB/MinIO snapshots, re‑apply prior migrations, re‑enable feature flags).