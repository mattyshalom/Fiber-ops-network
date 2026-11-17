# P0 — Discovery & Design Freeze

**Status:** Approved (design freeze complete; ready for P1 foundation work subject to standard implementation review)  
**Scope:** POP management, Dome closure tracking, Project closure workflow  
**Constraint:** No schema/code changes in this phase — this package locks domain rules and technical contracts for P1 implementation. Early prototype code/routes/UI that predate freeze must be reconciled to these approved contracts in P1.

## Goal

Lock domain rules and technical contracts before schema/code changes, aligned with the current FiberOps baseline (Next.js 15 / React 19 / TypeScript, Prisma + PostgreSQL/PostGIS, org-scoped APIs, versioned mutations, append-only audit patterns).

## Deliverables (this package)

| Deliverable | Artifact | Covers |
|---|---|---|
| POP domain & contract | [01-pop-management.md](01-pop-management.md) | Site profile fields, readiness states, capacity metrics (racks/ODF/power/ports), equipment scope (child assets), commissioning checklist items/templates, RBAC, audits, APIs, wireframes, migration, tests |
| Closure domain & contract | [02-dome-closure-tracking.md](02-dome-closure-tracking.md) | Closure types/terminology, capacity & utilization (derived from recorded splices/strands), seal/condition states, inspections (`ClosureInspection`), cadence/thresholds, RBAC, audits, APIs, wireframes, migration, tests |
| Project closure domain & contract | [03-project-closure-workflow.md](03-project-closure-workflow.md) | Lifecycle states, mandatory closeout gates (as-built, BOQ/material reconciliation, punch-list, handover, sign-off), waiver/SoD rules, sign-off roles, immutable snapshot/hash, RBAC, audits, APIs, wireframes, migration, tests |
| Cross-cutting technical contracts | [04-cross-cutting.md](04-cross-cutting.md) | Consolidated RBAC matrix, audit events, optimistic concurrency/version + JSON merge rules, API conventions, UX wireframe handoff, migration/backfill strategy, test plan |

## Exit criteria (P0 complete / ready for P1)

- [x] **Stakeholder review completed** (Planning, NOC, Field/Supervisor, Inventory/Commercial as applicable) for each domain doc. *(Approved by operator for this freeze package.)*
- [x] **Decisions confirmed** for all previously proposed items in the domain docs (see "Confirmed decisions" in docs 01–03 and consolidated decisions in doc 04).
- [x] **Schema + API spec approved** (entities, fields, enums, constraints, route contracts in docs 01–04).
- [x] **RBAC/gate policy approved** (who can view/edit/inspect/waive/approve/close; separation-of-duties rules).
- [x] **Checklist & sign-off templates approved** (POP commissioning checklist/template policy, closure inspection template/cadence, project closeout gates, handover/sign-off roles).
- [x] **Migration/backfill plan approved** (idempotent, additive, verified on DB copy, rollback noted), including legacy completed-project closeout handling.
- [x] **UX wireframes approved** for implementation handoff (POP, Closure, Closeout) at the fidelity described in docs 01–04 (hi-fi Figma artifacts referenced/approved as P1 UI baseline).
- [x] **Test plan approved** (unit, integration/PostgreSQL, regression, UAT scenarios).

## Current baseline (anchors)

- **Assets/map:** `Asset` (`type`, `status`, `ownership`, `geometry`/PostGIS `geom`, `properties`, `strandCount`, `projectId`, `version`). Map kinds include `POP`, `CLOSURE`, `FDT`, `FAT`, `CABLE`, `TERMINAL`, `CUSTOMER` (`app/map-workspace.tsx`, `app/api/assets/*`).
- **Topology/box records:** `FiberStrand`, `FiberEndpoint` (`TerminationType` includes `DOME`), `FiberConnection` (PROPOSED/COMMISSIONED/RETIRED, optional `assetId` splice location), `OpticalSplitter`, `SplitterOutput`, `FatPort`; aggregated in Box records (`app/records-workspace.tsx`, `app/api/boxes/[id]`, `app/api/connections/*`).
- **Projects:** `Project` (`PLANNED|ACTIVE|ON_HOLD|COMPLETED|CANCELLED`), `ProjectRevision`, `ProjectApproval`, `ProjectBOQ` (`items` JSON: `cables/splitters/closures/materials` + labor/costs), managed in `ProjectsWorkspace` (`app/map-workspace.tsx`) via `app/api/projects/route.ts`.
- **Inventory linkage:** `InventoryMovement.projectId`, `InventoryReservation.projectId`; `InventoryLocation.popAssetId` links stock locations to POP assets.
- **Field/ops:** surveys (`AssetSurvey`), incidents (serving POP/region, SLA), department/staff workflows, append-only `AuditEvent` (`prisma/schema.prisma`, `app/api/*`).
- **RBAC helpers:** `lib/roles.ts` (`canEditTopology`, `isAdminRole`, survey/incident/inventory/port roles, and closeout/pop/closure helpers where present); project manage = topology editors, project approve = admin or `NETWORK_PLANNER` baseline.
- **Existing prototype/early implementation (to reconcile in P1):** `app/project-closeout-panel.tsx`, closeout/close routes under `app/api/projects/[id]/*`, and related helpers (`lib/closeout.ts`, `lib/audit-events.ts`) — must conform to the frozen contracts.

## Implementation sequence after freeze

1. **P1 — Foundation:** migrations/indexes/constraints, idempotent backfills, shared types/validators, JSON merge helper, reconciliation & gate engines, audit constants, unit tests; align prototype closeout code/routes to spec.
2. **P2 — POP management:** APIs, `PopWorkspace`, map/list integration, export.
3. **P3 — Closure tracking:** APIs/entities (`ClosureInspection`), closure views/inspections, utilization, box/map integration.
4. **P4 — Project closure workflow:** closeout APIs/state machine, punch/sign-off, reconciliation snapshots/hash, closeout UI and snapshot view.
5. **P5–P6:** integration/reporting/hardening, QA/UAT/rollout.

## Notes

- All prior "Proposed / To confirm" decision records are resolved and marked **Confirmed** in docs 01–03/04.
- Keep contracts additive and org-scoped; preserve existing trace, map, project revision/BOQ, and inventory behavior unless explicitly versioned.
- P1 implementation must trace back to these artifacts (schema fields, route shapes, gates, audits, and tests).