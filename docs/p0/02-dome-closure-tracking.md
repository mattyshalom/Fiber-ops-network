# 02 — Dome / Closure Tracking: Domain & Contract

**Status:** Approved (P0 design freeze).  
**Owner:** NOC + Field/Supervisor  
**Anchors:** `Asset` (type `CLOSURE`), `FiberConnection` (splice location `assetId`), `TerminationType.DOME`, `AssetSurvey`

## 1. Domain model

A **closure** (dome/splice/branch closure) is an `Asset` of `type = "CLOSURE"` with a profile in `Asset.properties.closure`. Utilization is **derived from recorded topology**, not manually stored: based on splices/strands associated with the closure (`FiberConnection.assetId`).

### 1.1 Closure types / terminology

**Confirmed enums:**
- `closureType`: `DOME`, `INLINE`, `BRANCH`, `FAT_ENCLOSURE`, `TRAY`, `CUSTOM`
- `sealState`: `SEALED`, `OPEN`, `DAMAGED_SEAL`, `UNKNOWN`
- `condition`: reuses `AssetCondition` (and must stay consistent with `Asset.condition` where applicable)

### 1.2 Profile fields (`properties.closure`)

| Field | Type | Required | Notes |
|---|---|---|---|
| `closureType` | enum | yes | see §1.1 |
| `manufacturer` | string | no | |
| `model` | string | no | |
| `trayCount` | int | no | |
| `spliceCapacity` | int | yes | declared max splices; `0` means unprofiled/unknown capacity |
| `sealState` | enum | yes | default `SEALED` for new profiled records; legacy backfill may set `UNKNOWN` |
| `condition` | enum | yes | aligns with asset condition |
| `installedAt` | date | no | ISO date |
| `lastInspectedAt` | date | derived/cache | from latest inspection |
| `inspectionCadenceDays` | int | yes (default) | **Confirmed default:** `180` days |
| `nextInspectionDueAt` | date | derived/cache | `lastInspectedAt + inspectionCadenceDays` |
| `notes` | string | no | |

### 1.3 Capacity & utilization (derived)

- `spliceCapacity`: declared max splices from profile.
- `splicesUsed`: derived = count of `FiberConnection` records with `assetId = closure.id` and `status != RETIRED` (and org-scoped).
- `strandsThrough`: derived = count of distinct strand identifiers participating in those non-retired splices (via endpoint A/B strand refs as defined in topology schema).
- `utilizationPct = round((splicesUsed / spliceCapacity) * 100, 1)` when `spliceCapacity > 0`; `null` when capacity is `0`/unprofiled.
- **Confirmed thresholds:** `WARNING >= 80%`, `CRITICAL >= 95%`, `OK < 80%` (when utilization is known).

Utilization/thresholds are computed by API/helpers for UI and reporting; no stored manual override as source of truth.

### 1.4 Seal / condition states & inspection

**Confirmed inspection storage (P1):** dedicated `ClosureInspection` table/entity (org-scoped, append-only records), linked by `closureAssetId` (and `organizationId`). `AssetSurvey` remains the general survey mechanism and is not the primary closure-inspection store (inspections may optionally reference survey/evidence artifacts).

Inspection record fields:
`{id, organizationId, closureAssetId, inspectedAt, inspectedBy, sealState, condition, traySummary?, splicesObserved?, photoUrls[], findings, correctiveAction?, nextDueAt, createdAt}`.

Cadence/overdue:
- `inspectionCadenceDays` defaults to `180` (configurable per closure/profile in P1; global/org default policy can be added later).
- `nextDueAt = inspectedAt + inspectionCadenceDays`.
- Closure is **overdue** when `nextDueAt` is in the past and closure is not `RETIRED`.

## 2. RBAC

| Action | Roles |
|---|---|
| View closures/list/detail/utilization | all authenticated (org-scoped) |
| Edit closure profile | `canEditTopology` / `canManagePop`-equivalent topology editors (via `canInspectClosure` where appropriate for field updates, finalized by role map) |
| Record inspection | `canInspectClosure` (includes topology editors and `ENGINEER` per baseline role helpers) |
| Change seal state (profile/inspection context) | `canInspectClosure` |
| Retire closure | admin only (`isAdminRole`) |

`lib/roles.ts` helper: `canInspectClosure`.

## 3. Audit events

Append-only `AuditEvent`, one per mutation: `CLOSURE_CREATED`, `CLOSURE_PROFILE_UPDATED`, `CLOSURE_SEAL_CHANGED`, `CLOSURE_INSPECTION_RECORDED`, `CLOSURE_RETIRED`. Payload includes `{assetId/closureId, orgId, actorId, action, before, after, reason?, version, createdAt}`; inspection events include inspection id and evidence/findings summary references.

## 4. API contracts (org-scoped, versioned where mutable)

- `GET /api/assets?type=CLOSURE` — list closures; filters `sealState`, `condition`, `overdue`, search, pagination.
- `GET /api/assets/:id` — closure detail including profile and derived utilization summary.
- `PATCH /api/assets/:id` — versioned profile update (top-level `properties` merge; `properties.closure` updates must not clobber other keys). 409 on version mismatch.
- `POST /api/closures/:id/inspections` — create inspection (`ClosureInspection`), update derived/cache inspection fields on profile/asset as applicable.
- `GET /api/closures/:id/inspections` — list inspection history (newest first).
- `GET /api/closures/:id/utilization` — derived metrics (`splicesUsed`, `strandsThrough`, `utilizationPct`, threshold band) and linked splice summary.

All routes enforce org scoping and auth; mutations emit audit events in-transaction.

## 5. UX wireframe (text, P0) — hi-fi required for freeze

**Approved layout/behavior (P0):**
- **Closure list:** code, name/label, closure type, seal badge, condition, utilization bar/band, last inspected, next due/overdue flag, actions. Filters for type/seal/condition/overdue/search.
- **Closure detail tabs:** **Profile**, **Utilization/Splices** (derived counts + linked splice list), **Inspections** (history + "Record inspection" form), **Map**, **Audit**.
- **Inspection form:** inspected date/by (default current user/time), seal state, condition, findings, corrective action, photos/evidence refs, cadence override (optional) and computed next due.
- **Map:** closure marker with seal/utilization indicator; click shows splice count/utilization badge and quick actions.
- **Hi-fi wireframes (Figma):** approved for implementation handoff covering list/detail/inspection form, utilization states (unknown/OK/warn/critical), overdue states, and empty/error/loading states.

## 6. Migration / backfill (P1, approved plan)

- Add/backfill `properties.closure` for existing `CLOSURE` assets idempotently; preserve unknown existing keys.
- Defaults for legacy/unprofiled records: `closureType = "CUSTOM"` if unknown, `spliceCapacity = 0` (unprofiled → utilization `null`), `sealState = "UNKNOWN"` if unknown, `inspectionCadenceDays = 180`, `lastInspectedAt = null`, `nextInspectionDueAt = null`.
- No historical inspection rows fabricated; inspection history starts at first recorded inspection.
- Create additive indexes/entities for `ClosureInspection` as per P1 schema (org-scoped, closure/date).
- Verification: counts of CLOSURE assets profiled, null/invalid enum checks, derived utilization spot checks against splice data, idempotent re-run no diffs.
- Rollback: reverse migration/scripts; additive JSON/table changes removable without altering core topology records.

## 7. Test plan (approved)

- **Unit:** derived utilization and distinct-strand counting, utilization/threshold bands, overdue calculation, cadence defaulting.
- **Integration (PostgreSQL):** org-scoping, version conflict 409, splice aggregation correctness, inspection creation updates derived fields, audit append transactional.
- **Regression:** existing connection/splice/topology flows and asset CRUD/map rendering unchanged.
- **UAT:** profile a closure, record inspections, observe seal/overdue/utilization changes from real splice data, retire closure (admin).

## Confirmed decisions (P0)

- `closureType` final list: `DOME`, `INLINE`, `BRANCH`, `FAT_ENCLOSURE`, `TRAY`, `CUSTOM`.
- **Inspection storage:** dedicated `ClosureInspection` table/entity (not `AssetSurvey` subtype).
- **Default inspection cadence:** 180 days.
- **Utilization thresholds:** warning at 80%, critical at 95% (known utilization only).