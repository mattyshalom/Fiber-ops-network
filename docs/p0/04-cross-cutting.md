# 04 — Cross-Cutting Technical Contracts

**Status:** Approved (P0 design freeze).  
**Covers:** RBAC matrix, audit events, optimistic concurrency/version rules, API contracts, UX wireframes, migration/backfill, test plan.

## 1. RBAC matrix (consolidated, approved)

Roles: `PLATFORM_ADMIN`, `ORG_ADMIN`, `NETWORK_PLANNER`, `NOC_ENGINEER`, `FIELD_SUPERVISOR`, `ENGINEER`, `CUSTOMER_SUPPORT`.

| Capability | Admin | Planner | NOC | FieldSup | Engineer | CustSupport |
|---|---|---|---|---|---|---|
| View assets/map (org-scoped) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Edit topology/assets | ✓ | ✓ | ✓ | ✓ | — | — |
| POP manage (profile/readiness/checklist) | ✓ | ✓ | ✓ | ✓ | — | — |
| Closure inspect / record inspection / change seal | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| Project closeout manage (initiate, gates, punch, evidence) | ✓ | ✓ | ✓ | ✓ | — | — |
| Project approve | ✓ | ✓ | — | — | — | — |
| Close project (finalize) | ✓ | ✓ | — | — | — | — |
| Waive gate / waive checklist item (with SoD) | ✓ | ✓ | — | — | — | — |
| Record closeout sign-off (role-eligible) | ✓ | ✓ | ✓ | — | — | — |
| Inventory manage | ✓ | ✓ | ✓ | ✓ | — | — |
| Port reserve | ✓ | ✓ | ✓ | ✓ | — | ✓ |
| Reopen closed project / retire POP or closure | ✓ | — | — | — | — | — |

Helpers in `lib/roles.ts` (approved to implement/keep aligned): `canManagePop`, `canInspectClosure`, `canManageProjectCloseout`, `canWaiveGate`, `canSignOff`, `canCloseProject` (plus existing helpers). P1 enforces role-specific sign-off eligibility and SoD in service/route logic.

## 2. Audit events (consolidated, approved)

Append-only `AuditEvent` (existing). New domain events (docs 01–03): POP (`POP_CREATED`, `POP_PROFILE_UPDATED`, `POP_READINESS_CHANGED`, `POP_CHECKLIST_ITEM_UPDATED`, `POP_CHECKLIST_WAIVED`, `POP_RETIRED`), Closure (`CLOSURE_CREATED`, `CLOSURE_PROFILE_UPDATED`, `CLOSURE_SEAL_CHANGED`, `CLOSURE_INSPECTION_RECORDED`, `CLOSURE_RETIRED`), Project closeout (`PROJECT_CLOSEOUT_INITIATED`, `PROJECT_CLOSEOUT_GATE_UPDATED`, `PROJECT_CLOSEOUT_WAIVED`, `PROJECT_CLOSEOUT_SIGNED`, `PROJECT_CLOSED`, `PROJECT_REOPENED`).

Common payload (minimum): `{organizationId, actorId, entityType, entityId, action, before?, after?, reason?, version, details?, createdAt}`. **All mutations emit exactly one audit event in the same transaction** as the state change; close/reopen include snapshot hash/reference where applicable.

## 3. Optimistic concurrency / version rules (approved)

- All mutable domain entities carry `version Int @default(1)` (or equivalent app-enforced version field where schema already exists).
- Mutations accept `version` in body or `If-Match` header; mismatch → `409 Conflict` with `{error, code: "VERSION_CONFLICT", currentVersion}`.
- Server increments `version` on successful write.
- Reads return current `version`.
- **Confirmed merge rule for JSON `properties`:** top-level key merge (e.g. updating `properties.pop` or `properties.closure` must not clobber unrelated sibling keys). P1 implements a shared merge helper and routes must use it for partial profile updates.

## 4. API contracts (general, approved)

- Base: `/api/...`, org-scoped via session `organizationId`; auth via existing session middleware.
- Pagination: `?page&limit` (default limit 50, max 200) for list endpoints.
- Errors: `{error, code?, currentVersion?, details?}` with appropriate HTTP status.
- Versioned mutations: `409` on conflict.
- Idempotency: closeout initiation idempotent per project; legacy/snapshot backfills idempotent by org/project/marker; close operations must not duplicate immutable snapshot records for the same finalized version.
- Domain route families as specified in docs 01–03 (assets/POPs/closures/closeout/close/reopen/snapshot/inspections/utilization/capacity).

## 5. UX wireframes (approved for P0 handoff)

Low-fi text wireframes in docs 01–03 define required structure. **P0 exit requires approved hi-fi wireframes (Figma)** for POP, Closure, and Project Closeout covering: layout, tab/section structure, field list/forms, action buttons, permissions/disabled states, empty/loading/error states, and key flows (commissioning/checklist/waiver, inspection/overdue/utilization, gate reconciliation/punch/sign-off/waiver/close/reopen/snapshot). These wireframes are approved as the implementation reference for P1–P4 UI work.

## 6. Migration / backfill strategy (approved)

Principles: additive, idempotent, org-scoped, verified on DB copy, rollback documented.

Approved steps (P1 execution):
1. Add enums/columns/tables/indexes additively (nullable or with defaults) as required (`properties` profiles, `ClosureInspection`, `ProjectCloseout`/punch/snapshot fields as finalized).
2. Backfill JSON profiles for existing POP/CLOSURE assets (idempotent, preserve unknown keys).
3. Create legacy closeout records/snapshots for already-completed projects (gates `NA`, reason "legacy closure (pre-closeout workflow)", snapshot/hash from current data).
4. Add supporting indexes (orgId, asset type/status, closure inspection by closure/date, closeout by org/project).
5. Run verification queries on a DB copy (counts, null/enum checks, linkage integrity, idempotent re-run diff).
6. Rollback: reverse migration scripts; additive JSON/table/index changes removable without destructive impact to core topology/project/inventory data.

## 7. Test plan (approved)

- **Unit:** validators, readiness/gate logic, SoD/waiver rules, reconciliation variance (5%), utilization/overdue/threshold calcs, JSON top-level merge helper, snapshot/hash immutability helpers.
- **Integration (PostgreSQL):** org isolation, version conflict 409, audit append (one per mutation, transactional), snapshot immutability, inspection/closeout flows, backfill idempotency and verification.
- **Regression:** existing asset CRUD/map/topology, project CRUD/revisions/approvals/BOQ, inventory linkage/movements/reservations, incident/survey flows unchanged.
- **UAT scenarios:** commission POP with checklist/evidence/waiver; inspect closure and observe derived utilization/overdue; close project end-to-end (gates, reconciliation, punch, sign-offs), waiver SoD enforcement, blocked-close cases, immutable snapshot review, admin reopen.

## 8. Decisions (consolidated)

All P0 "Proposed / To confirm" items in docs 01–03 are **Confirmed** (see each doc's "Confirmed decisions" section). Cross-cutting confirmations: top-level JSON `properties` merge, 409 version conflict contract, one-audit-per-mutation transactional rule, legacy closeout backfill as `NA (legacy)` with snapshot/hash, and hi-fi wireframes required/approved as handoff artifacts for P1.