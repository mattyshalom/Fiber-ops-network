# 03 — Project Closure Workflow: Domain & Contract

**Status:** Approved (P0 design freeze).  
**Owner:** Planning + Commercial/Inventory + NOC  
**Anchors:** `Project`, `ProjectRevision`, `ProjectApproval`, `ProjectBOQ`, `InventoryMovement`, `InventoryReservation`, `Asset.projectId`

## 1. Lifecycle states

Project status (stored in `Project.status`, validated app-side/API):

`PLANNED → ACTIVE → ON_HOLD ↔ ACTIVE → (COMPLETED | CANCELLED)`

Closure workflow governs `ACTIVE → COMPLETED` (and `ON_HOLD → COMPLETED` only after required approval/review as per RBAC). `CANCELLED` is a separate terminal outcome (not a closeout success path).

### 1.1 Closeout gates (mandatory unless waived)

A project may transition to `COMPLETED` only when all gates are `PASSED`, `WAIVED` (with SoD + reason), or `NA` (legacy/backfill cases only, per policy):

1. **As-built documentation (`asBuilt`)** — project assets have required geometry/properties complete and as-built evidence uploaded/linked.
2. **BOQ / material reconciliation (`boqReconciliation`)** — actual consumed/issued materials reconciled vs `ProjectBOQ`; variance within tolerance.
3. **Punch list (`punchList`)** — all punch items `CLOSED` or explicitly waived.
4. **Handover (`handover`)** — formal handover record with NOC acceptance evidence.
5. **Sign-off (`signOff`)** — required role sign-offs recorded (§1.3).

**Confirmed BOQ variance tolerance:** `5%` per reconciled material line/item by default (and/or aggregate as defined in P1 reconciliation engine spec), configurable only if explicitly introduced later; variances above tolerance block gate pass unless waived with reason and SoD.

### 1.2 Gate data model (P1)

`ProjectCloseout` (org-scoped, versioned):
`{id, organizationId, projectId, version, status: DRAFT|IN_REVIEW|APPROVED|CLOSED|REOPENED, gates, waivers[], signoffs, snapshot, snapshotHash?, closedAt, closedBy, reopenedAt?, reopenedBy?, createdAt, updatedAt}`.

`gates` structure (per gate): `{status: PENDING|PASSED|WAIVED|NA, evidence?, updatedBy?, updatedAt?, note?}`.

`ProjectPunchItem` (org-scoped): `{id, organizationId, projectId, description, severity (LOW|MEDIUM|HIGH|CRITICAL), status (OPEN|IN_PROGRESS|CLOSED|WAIVED), assignedTo?, dueDate?, evidence?, waiverReason?, closedAt, createdBy, createdAt, updatedAt}`.

### 1.3 Sign-off roles (separation of duties)

**Confirmed required sign-offs:** `PROJECT_MANAGER`, `NOC_ENGINEER`, `INVENTORY_MANAGER`, `ORG_ADMIN` (final). Sign-off is role-based and recorded as `{role, userId, at, note?}`. A user may not record conflicting sign-offs in violation of SoD policy (and cannot approve their own waiver where applicable). Final close requires all required role sign-offs present (or an explicitly documented/approved waiver path defined in P1 policy, default: none).

### 1.4 Waiver rules

Waiver record: `{id, gate, reason, waivedBy, waivedAt, approvedBy, approvedAt?, scope?}`.

- `reason` is mandatory.
- `approvedBy` must have waiver authority (admin or `NETWORK_PLANNER` per baseline) and **must differ** from `waivedBy`.
- A user cannot waive a gate they own/completed in the same action context where SoD applies (enforced in P1; at minimum waivor ≠ approver and no self-waiver).
- Waivers are audited and immutable in effect once recorded (corrections via follow-up auditable actions/versioning, not silent edits).

### 1.5 Immutable snapshot contents and storage

**Confirmed snapshot storage (P1):** immutable JSON snapshot stored on `ProjectCloseout.snapshot` (with `snapshotHash` recorded in closeout/audit for integrity). A separate `ProjectSnapshot` table is not required for P1; may be extracted later if size/query needs demand (additive). Once status is `CLOSED`, snapshot and closure outcome are immutable; corrections require reopen (admin-only) creating/advancing a new closeout/revision context per policy.

On `CLOSED`, snapshot includes:
- project header (id/code/name/region/status/dates/org)
- final/current `ProjectRevision` reference + content
- final `ProjectBOQ` (items, quantities, costs as applicable)
- asset list with geometry/properties (as-built state)
- reconciliation summary (planned vs actual materials + variance, tolerance result)
- punch list final state
- handover record + evidence references
- required sign-offs
- waiver log
- `closedAt`, `closedBy`, `closeoutVersion`, `snapshotHash`

## 2. RBAC

| Action | Roles |
|---|---|
| View closeout/snapshot | org-scoped project viewers (authenticated, project access) and above |
| Initiate closeout | topology editors / project managers (`canManageProjectCloseout`) |
| Edit gates, punch items, evidence | `canManageProjectCloseout` |
| Waive gate | admin or `NETWORK_PLANNER` (`canWaiveGate`) with SoD |
| Record sign-off | authorized sign-off roles/users per role mapping (`canSignOff` and role-specific eligibility) |
| Close project | admin or `NETWORK_PLANNER` (`canCloseProject`) only after all gates resolved and required sign-offs present |
| Reopen closed project | admin only (`isAdminRole`) with reason; creates auditable reopen state |

## 3. Audit events

Append-only `AuditEvent`, one per mutation, same transaction: `PROJECT_CLOSEOUT_INITIATED`, `PROJECT_CLOSEOUT_GATE_UPDATED`, `PROJECT_CLOSEOUT_WAIVED`, `PROJECT_CLOSEOUT_SIGNED`, `PROJECT_CLOSED`, `PROJECT_REOPENED` (and punch-item events as applicable in implementation). Payload includes `{orgId, actorId, entityType, entityId, action, before, after, reason?, version, createdAt}`; close/reopen records `snapshotHash`/reference.

## 4. API contracts (org-scoped, versioned)

- `POST /api/projects/:id/closeout` — initiate (idempotent if already exists; returns current).
- `GET /api/projects/:id/closeout` — status, gates, waivers, signoffs, punch summary, version.
- `PATCH /api/projects/:id/closeout/gates/:gate` — update gate status/evidence; `{status, evidence?, note?, version}`.
- `POST /api/projects/:id/closeout/waivers` — waive gate; `{gate, reason, approvedBy?, version}` (SoD enforced).
- `POST /api/projects/:id/closeout/signoffs` — record sign-off; `{role, version}` (or equivalent identity-bound payload).
- `POST /api/projects/:id/close` — finalize; requires resolved gates + required sign-offs; writes immutable snapshot/hash.
- `POST /api/projects/:id/reopen` — admin only; `{reason, version}`.
- `GET /api/projects/:id/snapshot` (or `/closeout/snapshot`) — read immutable snapshot for closed closeout.

All mutations require/validate closeout (and/or project) `version`; `409` on mismatch with `{error, code: "VERSION_CONFLICT", currentVersion}`. Existing early routes/UI must be aligned to these contracts during P1.

## 5. UX wireframe (text, P0) — hi-fi required for freeze

**Approved layout/behavior (P0):**
- **Project detail → Closeout tab:** overall status/version, gate checklist (As-built, BOQ reconciliation, Punch list, Handover, Sign-off) with status badges, evidence links, and per-gate actions.
- **Gate actions:** pass/fail/NA as applicable, attach evidence, waiver modal (reason, SoD-aware fields), audit context.
- **Reconciliation panel:** planned vs actual materials, variance %, tolerance indicator (5% default), blocking/waiver state.
- **Punch list table:** item, severity, assignee, due, status, evidence, close/waive actions.
- **Sign-off panel:** required roles (`PROJECT_MANAGER`, `NOC_ENGINEER`, `INVENTORY_MANAGER`, `ORG_ADMIN`) with recorded signer/time and missing-role indicators.
- **Close controls:** "Close project" enabled only when all gates resolved and required sign-offs present; confirmation shows snapshot summary.
- **Closed view:** read-only snapshot view with hash/timestamp, reopen action visible to admin only.
- **Hi-fi wireframes (Figma):** approved for implementation handoff including all states (draft/in-review/ready/closed/reopened), empty/error/loading, and SoD/permission-denied states.

## 6. Migration / backfill (P1, approved plan)

**Confirmed legacy completed-project strategy:** for existing projects already in `COMPLETED`/closed state, create a retroactive `ProjectCloseout` marked `CLOSED` with an immutable snapshot generated from available current data; set gates to `NA` with note/reason `"legacy closure (pre-closeout workflow)"` (no fabricated evidence/sign-offs/punch history). `waivers`/`signoffs` empty or explicitly marked legacy as applicable; `snapshotHash` recorded.

- Idempotent by `(organizationId, projectId)`/legacy marker; safe to re-run.
- Punch list: empty for legacy records.
- No destructive changes to existing project CRUD/revision/BOQ/inventory records.
- Verification on DB copy: all legacy-completed projects have one closed closeout + snapshot/hash; gate states all `NA` (legacy); counts consistent by org.
- Rollback: remove generated legacy closeout rows/snapshots via scripted reversal; no changes to core project status history beyond documented backfill scope.

## 7. Test plan (approved)

- **Unit:** gate evaluation, waiver SoD validation, 5% variance/tolerance logic, required sign-off completeness, snapshot immutability/hash generation.
- **Integration (PostgreSQL):** initiate/update/waive/signoff/close/reopen flows, version conflict 409, org-scoping, audit append (transactional), idempotent legacy backfill.
- **Regression:** project CRUD, revisions/approvals, BOQ, inventory linkage/movements/reservations unaffected.
- **UAT:** end-to-end closeout (all gates), waiver path with SoD, blocked close on open punch/over-tolerance/missing sign-off, close to immutable snapshot, admin reopen.

## Confirmed decisions (P0)

- **BOQ variance tolerance:** 5% (default, per reconciliation policy defined above).
- **Required sign-off roles:** `PROJECT_MANAGER`, `NOC_ENGINEER`, `INVENTORY_MANAGER`, `ORG_ADMIN`.
- **Legacy completed-project backfill:** retroactive `CLOSED` closeout with snapshot from current data, gates `NA (legacy)`, no fabricated evidence.
- **Snapshot storage:** immutable JSON on `ProjectCloseout.snapshot` + recorded `snapshotHash` (separate table deferred).