# P1 Foundation Runbook (additive / idempotent)

## Scope
- Schema: `ProjectCloseout` (snapshotHash/reopen/timestamps/index), `ProjectPunchItem` (evidence/waiver/timestamps/severity default/index), `ClosureInspection` (traySummary/splicesObserved/correctiveAction/createdAt/index).
- Domain libs: `lib/properties-merge.ts`, `lib/closeout.ts`, `lib/pop.ts`, `lib/closure.ts`.
- APIs/UI reconciled (prototype alignment): project closeout initiate/get, gates, waivers (SoD), signoffs (required roles), close (complete snapshot+hash, 5%/punch/signoff checks), reopen (admin), snapshot, punch-items; closure inspections/utilization; `app/project-closeout-panel.tsx`.

## Pre-apply
1. Backup DB / use a DB copy first.
2. Review migration: `prisma/migrations/20261111130647_p1_closeout_foundation/migration.sql` (additive).
3. `npx prisma generate`
4. Apply: `npx prisma migrate deploy` (or dev as appropriate) against DB copy, verify, then target env.

## Backfills (idempotent, run on DB copy first)
- `npx tsx scripts/backfill-p0-profiles.ts` — backfills `properties.pop` / `properties.closure` defaults (preserves unknown keys).
- `npx tsx scripts/backfill-legacy-closeouts.ts` — creates retroactive CLOSED closeouts for legacy completed projects: gates `NA`, reason "legacy closure (pre-closeout workflow)", snapshot+hash from current data, no fabricated evidence/signoffs/punch.

## Verification queries (examples)
- Legacy completed projects have closeout: `SELECT count(*) FROM "Project" p LEFT JOIN "ProjectCloseout" c ON c."projectId"=p.id WHERE p.status='COMPLETED' AND c.id IS NULL;` (expect 0 after backfill)
- Legacy gates NA: inspect `gates` json for backfilled rows.
- POP/CLOSURE profiles present: spot-check `properties->'pop'` / `properties->'closure'` for existing POP/CLOSURE assets.
- Idempotency: re-run backfills, expect "skipped/no-change" counts and no diffs.

## Rollback (documented)
- Reverse migration SQL: drop added columns/indexes if required (data loss for those columns only), restore prior indexes. Prefer restoring DB backup/snapshot for full rollback.
- Backfill rollback: delete only rows/keys created by scripts (legacy closeouts marked by reason/hash context; remove `properties.pop`/`properties.closure` keys added where appropriate) — test on copy.

## Tests
- Unit (foundation): `npx vitest run lib/closeout.test.ts lib/closure.test.ts lib/pop.test.ts lib/properties-merge.test.ts`
- Full: `npm test` and integration on PostgreSQL test DB (org-scope, 409, audit-in-tx, closeout flow, backfill idempotency).