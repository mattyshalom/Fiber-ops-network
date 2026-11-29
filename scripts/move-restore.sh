#!/usr/bin/env bash
# Move FiberOps to another server, step 2 of 2: load the exported database here.
#
#   scripts/move-restore.sh <file.dump> [--replace]
#
# Run from the checkout on the new server, after .env is filled in (with the SAME
# SESSION_SECRET as the old machine, or stored device and payment credentials cannot
# be read) and before the app is started for the first time.
#
#   1. starts only the database service (docker compose up -d database);
#   2. refuses to touch a database that already holds organizations, unless --replace
#      (with --replace it first saves that database to BACKUP_DIR);
#   3. recreates the empty database and restores the dump into it;
#   4. runs the migrate service (migrations newer than the dump; never demo data);
#   5. prints the record counts to compare with what move-export.sh printed.
#
# It does not start the app, the workers or anything in the "billing" profile.
# Afterwards: scripts/deploy.sh (or docker compose up -d).
set -euo pipefail
cd "$(dirname "$0")/.."

say() { printf '\033[1m[move-restore]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[move-restore] %s\033[0m\n' "$*" >&2; exit 1; }

DUMP="${1:-}"; REPLACE="${2:-}"
[ -n "$DUMP" ] && [ -f "$DUMP" ] || die "Usage: scripts/move-restore.sh <file.dump> [--replace]"
[ -z "$REPLACE" ] || [ "$REPLACE" = "--replace" ] || die "Unknown option: $REPLACE"
[ -f .env ] || die "No .env here. Copy .env.example to .env and fill it in first (same SESSION_SECRET as the old machine)."
grep -qE '^SESSION_SECRET=.{20,}' .env || die "SESSION_SECRET is missing or short in .env. Use the old machine's value."
if grep -qE '^SEED_DEMO_DATA="?true' .env; then die "SEED_DEMO_DATA is true in .env. Set it to false: demo data must never touch live records."; fi

env_value() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/\r$//"; }
BACKUP_DIR=$(env_value BACKUP_DIR || true); BACKUP_DIR="${BACKUP_DIR:-./backups}"

say "Starting the database only ..."
docker compose up -d database
CID=$(docker compose ps -q database)
for _ in $(seq 1 40); do
  if docker exec "$CID" pg_isready -h 127.0.0.1 -U fiberops -d fiberops >/dev/null 2>&1; then break; fi
  sleep 3
done
docker exec "$CID" pg_isready -h 127.0.0.1 -U fiberops -d fiberops >/dev/null || die "The database did not start (docker compose logs database)."
psql_c() { docker exec "$CID" psql -U fiberops -d "${2:-fiberops}" -Atc "$1"; }

# Anything else connected (an app started too early) would block the restore.
RUNNING=$(docker compose ps --services --status running | grep -vx database || true)
if [ -n "$RUNNING" ]; then say "Stopping: $(echo $RUNNING)"; docker compose stop $RUNNING; fi

ORGS=$(psql_c "select count(*) from \"Organization\"" 2>/dev/null || echo 0)
if [ "$ORGS" != "0" ]; then
  [ "$REPLACE" = "--replace" ] || die "This database already holds $ORGS organization(s). Nothing changed. Re-run with --replace to overwrite it (it is backed up first)."
  mkdir -p "$BACKUP_DIR"
  SAVED="$BACKUP_DIR/before-move-restore-$(date +%Y%m%d-%H%M).dump"
  docker exec "$CID" pg_dump -U fiberops -d fiberops -Fc > "$SAVED"
  say "Saved the existing database to $SAVED"
fi

say "Recreating the database and restoring $DUMP ..."
psql_c "select pg_terminate_backend(pid) from pg_stat_activity where datname='fiberops' and pid <> pg_backend_pid()" postgres >/dev/null
docker exec "$CID" dropdb -U fiberops --if-exists fiberops
docker exec "$CID" createdb -U fiberops -T template0 -O fiberops fiberops
docker exec -i "$CID" pg_restore -U fiberops -d fiberops --no-owner --no-privileges --exit-on-error < "$DUMP"

say "Applying any newer migrations (never demo data) ..."
SEED_DEMO_DATA=false docker compose run --rm migrate

say "Restored. Compare with the counts move-export.sh printed:"
psql_c "select 'organizations ' || count(*) from \"Organization\"
  union all select 'platform organizations ' || count(*) from \"Organization\" where \"isPlatform\"
  union all select 'users ' || count(*) from \"User\"
  union all select 'customers ' || count(*) from \"Customer\"
  union all select 'network assets ' || count(*) from \"Asset\"
  union all select 'monitored devices ' || count(*) from \"NmsDevice\"
  union all select 'ONTs ' || count(*) from \"NmsOnt\"
  union all select 'migrations ' || count(*) from _prisma_migrations where finished_at is not null" | sed 's/^/    /'
say "Next: scripts/deploy.sh to build and start the app and workers (not billing/RADIUS)."
