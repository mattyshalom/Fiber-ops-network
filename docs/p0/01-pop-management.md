# 01 — POP Management: Domain & Contract

**Status:** Approved (P0 design freeze).  
**Owner:** Planning + NOC + Field/Supervisor  
**Anchors:** `Asset` (type `POP`), `InventoryLocation.popAssetId`, `AssetSurvey`, `Incident` (serving POP)

## 1. Domain model

A **POP** (Point of Presence) is an `Asset` of `type = "POP"` carrying site profile, readiness, and capacity metadata in `Asset.properties` (JSON, org-scoped). No new top-level table in P0/P1; profile lives under `Asset.properties.pop`. A `PopProfile` sidecar may be promoted later only if query/index pressure requires it (tracked as P2+ optimization, not a P1 prerequisite).

### 1.1 Site profile fields (`properties.pop`)

| Field | Type | Required | Notes |
|---|---|---|---|
| `siteCode` | string | yes | org-unique; mirrors `Asset.code` |
| `siteName` | string | yes | mirrors `Asset.name` |
| `regionId` | uuid | yes | FK `Region` |
| `address` | string | no | |
| `coordinates` | `{lat,lng}` | yes | drives `geom` |
| `siteType` | enum | yes | `PRIMARY_POP`, `SECONDARY_POP`, `EDGE_POP`, `CABINET` (**Confirmed:** `CABINET` is tracked as a POP-type site asset for readiness/capacity) |
| `ownership` | enum | yes | reuses `Ownership` (`OWNED`/`LEASED`/`PARTNER`/`UNKNOWN`) |
| `powerSource` | enum | no | `GRID`, `SOLAR`, `GENERATOR`, `UPS`, `HYBRID`, `UNKNOWN` |
| `powerCapacityKva` | number | no | installed/contracted capacity |
| `powerDrawKva` | number | no | manual or derived input (see §1.3) |
| `floorAreaSqm` | number | no | |
| `accessNotes` | string | no | |
| `contactPerson` | string | no | |
| `contactPhone` | string | no | |

### 1.2 Readiness states

POP lifecycle (stored in `Asset.status`, validated for POP assets):

`PLANNED → INSTALLED → COMMISSIONED → (DAMAGED | RETIRED)`

- `PLANNED`: site identified, not built.
- `INSTALLED`: equipment physically in place, not yet commissioned.
- `COMMISSIONED`: acceptance passed; live for service.
- `DAMAGED`: degraded/unavailable; incident-driven or manual by NOC/engineer/admin.
- `RETIRED`: terminal; admin only.

Transition rules (P1 gate engine):
- `PLANNED → INSTALLED`: requires site profile complete (`siteCode`, `siteName`, `regionId`, `coordinates`, `siteType`, `ownership`) and at least one linked rack/equipment record (or explicit waiver by admin/`NETWORK_PLANNER` with reason).
- `INSTALLED → COMMISSIONED`: requires all required commissioning checklist items `DONE` or `NA`, or approved waivers (SoD: completer ≠ waivor/approver as applicable).
- `COMMISSIONED → DAMAGED`: allowed for `canManagePop` roles; reason required.
- `DAMAGED → COMMISSIONED|RETIRED`: admin/`NETWORK_PLANNER` (restore) or admin (retire), with reason.
- Any → `RETIRED`: admin only, with reason and audit snapshot of profile/checklist state.

### 1.3 Capacity metrics

Stored in `properties.pop.capacity` (snapshot/cache fields may be refreshed by API; derived definitions are canonical):

| Metric | Type | Definition |
|---|---|---|
| `racksTotal` | int | installed rack capacity/count |
| `racksUsed` | int | derived: racks with ≥1 installed equipment record |
| `odfFrames` | int | ODF frames installed |
| `odfPortsTotal` | int | sum of ODF port capacity |
| `odfPortsUsed` | int | derived from terminated endpoints associated with this POP |
| `powerCapacityKva` | number | from site profile |
| `powerDrawKva` | number | **Confirmed:** derived from linked equipment `ratedPowerKva`/`powerDrawKva` when ratings are available; otherwise manual value with `powerDrawSource: "MANUAL"` (no automatic derivation in P1 without ratings) |
| `fiberPortsTotal` | int | aggregate FAT/terminal/service port capacity at POP |
| `fiberPortsUsed` | int | derived |

Utilization % = `used/total * 100`, rounded to 1 decimal; `null` when total is `0` or unknown. Capacity endpoint returns both raw counts and utilization.

### 1.4 Equipment scope

**Confirmed (P1):** equipment at a POP is modeled as child `Asset` rows (org-scoped) linked to the POP (via `parentAssetId` where available, else explicit `properties.popId`/location linkage defined in P1 schema/API). Expected equipment asset types include `RACK`, `ODF`, `ROUTER`, `SWITCH`, `POWER`, `OTHER` (additive; existing type handling unchanged). POP detail aggregates child equipment/capacity from these records. `properties.pop.equipment[]` is reserved only for non-asset notes/metadata, not the source of truth for managed equipment.

### 1.5 Commissioning checklist items

**Confirmed:** checklist templates are **org-configurable and versioned**. A default global template is seeded/provided; orgs may override with their own active template version. Each POP stores `properties.pop.checklistTemplateId`, `checklistTemplateVersion`, and instance `properties.pop.checklist[]`.

Default required checklist items:
- Site civil works complete
- Power & grounding installed
- Rack & ODF installed
- Fiber termination & splicing complete
- Equipment racked & cabled
- Power-on & burn-in passed
- Acceptance test (OTDR/loss) passed
- Documentation uploaded (as-built, photos)
- Handover to NOC

Each item: `{id, label, required, status: PENDING|DONE|NA, completedBy, completedAt, evidenceUrl, waivedBy?, waivedAt?, waiverReason?}`. Waiving a required item requires admin or `NETWORK_PLANNER`, a reason, and SoD (waivor/approver must differ from completer for that item/action as enforced in P1).

## 2. RBAC (POP)

| Action | Roles |
|---|---|
| View POP list/detail | all authenticated (org-scoped) |
| Edit site profile / equipment linkage metadata | `canEditTopology` / `canManagePop` |
| Change readiness state | `canManagePop` (commissioning gated by checklist/waivers) |
| Update checklist item | `canManagePop` |
| Waive checklist item | admin or `NETWORK_PLANNER` (`canWaiveGate`) with reason + SoD |
| Retire POP | admin only (`isAdminRole`) |
| Export POP report | `canEditTopology` and/or `NOC_ENGINEER` (read/export scope) |

`lib/roles.ts` helper: `canManagePop` (topology editors per baseline, finalized in P1 role map).

## 3. Audit events

Append-only `AuditEvent`, one event per mutation (same transaction): `POP_CREATED`, `POP_PROFILE_UPDATED`, `POP_READINESS_CHANGED`, `POP_CHECKLIST_ITEM_UPDATED`, `POP_CHECKLIST_WAIVED`, `POP_RETIRED`. Payload includes `{assetId, orgId, actorId, action, before, after, reason?, version, createdAt}` and evidence references where applicable.

## 4. API contracts (org-scoped, versioned mutations)

- `GET /api/assets?type=POP` (existing, extended) — list; filters: `readiness`, `regionId`, `search`, pagination `page&limit`.
- `GET /api/assets/:id` (existing) — detail; POP profile in `properties.pop`, includes `version`.
- `PATCH /api/assets/:id` (existing, versioned) — update profile; requires version match (`version` in body or `If-Match`). **Confirmed merge rule:** top-level merge within `properties` (e.g. update `properties.pop` without clobbering unrelated keys such as `properties.closure`).
- `POST /api/pops/:id/readiness` — `{targetStatus, reason?, version, checklistWaivers?}`; validates transition gates.
- `POST /api/pops/:id/checklist/:itemId` — `{status, evidenceUrl?, reason?, version}`.
- `GET /api/pops/:id/capacity` — derived metrics (canonical).

Mutations return `409` on version mismatch with `{error, code: "VERSION_CONFLICT", currentVersion}`.

## 5. UX wireframe (text, P0) — hi-fi required for freeze

**Approved layout/behavior (P0):**
- **POP list:** table with code, name, region, site type, readiness badge, racks used/total, ODF ports used/total, power utilization %, last survey/inspection date, actions. Filters: region, readiness, type, search. Empty state and load/error states defined.
- **POP detail tabs:** **Profile** (site/contact/power/ownership fields), **Capacity** (derived metrics/utilization bars), **Equipment** (linked child assets table + add/link action), **Commissioning checklist** (item status, evidence, waiver modal with reason/SoD), **Surveys/Incidents**, **Audit** (append-only timeline).
- **Map:** POP marker color-coded by readiness; click opens side panel with summary, capacity snapshot, and "Open detail" action.
- **Hi-fi wireframes (Figma):** approved for implementation handoff covering all above states, field-level forms, action buttons, empty/error/loading states, and responsive behavior for desktop/tablet field use.

## 6. Migration / backfill (P1, approved plan)

Principles: additive, idempotent, org-scoped, verified on DB copy, rollback documented.

- Backfill `properties.pop` for existing POP assets from known/free-form keys where present; do not remove unknown keys.
- Default readiness mapping: existing `Asset.status=COMMISSIONED` → `COMMISSIONED`; `DAMAGED`/`RETIRED` preserved; all others → `PLANNED` unless evidence indicates installed (documented heuristic).
- Create empty checklist instance (not blocking) from default template; do not auto-complete historical items.
- Default `siteType` for legacy/unmapped POPs: `SECONDARY_POP` with `needsReview=true` flag in profile.
- Index/constraint work additive (P1): org/type/status/readiness-query support as needed.
- Verification: counts by org/status/type, null/required-field checks, sample geometry/profile integrity, idempotent re-run produces no diffs.
- Rollback: reverse scripts; JSON additions removable by scripted key removal; no destructive changes to core asset rows.

## 7. Test plan (approved)

- **Unit:** readiness transition validation/gates, utilization calculations and null handling, checklist completion/waiver rules, SoD checks, top-level `properties` merge behavior.
- **Integration (PostgreSQL):** org-scoping, version conflict 409, audit append (one per mutation, transactional), readiness/checklist/capacity endpoints, backfill idempotency.
- **Regression:** existing asset CRUD, map rendering, topology/project/inventory flows unaffected.
- **UAT:** create/commission a POP end-to-end with checklist/evidence/waiver; view capacity; retire with audit; export/report.

## Confirmed decisions (P0)

- `siteType` enum includes `PRIMARY_POP`, `SECONDARY_POP`, `EDGE_POP`, `CABINET`; **`CABINET` is treated as a POP-type site asset**.
- **Equipment modeled as child `Asset` rows** linked to POP; aggregated in POP view (sidecar list not source of truth).
- **Power draw:** derived from equipment ratings when available, otherwise manual with source flag.
- **Checklist templates:** org-configurable, versioned; default global template provided.