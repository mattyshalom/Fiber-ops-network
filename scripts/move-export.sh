#!/usr/bin/env bash
# Move FiberOps to another server, step 1 of 2: export this machine's database.
#
#   scripts/move-export.sh [container] [output-folder]
#
#   container      the PostgreSQL container to read (default: tn-fiberops-database-1,
#                  the development database; on a compose server use the "database"
#                  service's container name)
#   output-folder  where the dump is written (default: $MOVE_OUT, else ./backups, which
#                  git ignores)
#
# Writes fiberops-move-<date>.dump (pg_dump custom format, the whole database), checks
# that it can be read back, and prints the record counts the restore will be checked
# against. It only reads the database.
#
# Stop the app and workers here first: anything saved after the export does not move.
# Then copy the dump to the new server by USB stick or scp — never through a chat,
# e-mail or cloud folder: it holds customers, staff accounts and device credentials.
# Step 2 on the new server: scripts/move-restore.sh <dump>.
set -euo pipefail
cd "$(dirname "$0")/.."

CONTAINER="${1:-tn-fiberops-database-1}"
OUT="${2:-${MOVE_OUT:-./backups}}"
STAMP=$(date +%Y%m%d-%H%M)
FILE="fiberops-move-$STAMP.dump"

say() { printf '\033[1m[move-export]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[move-export] %s\033[0m\n' "$*" >&2; exit 1; }
psql_c() { docker exec "$CONTAINER" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$0"' "$1"; }

docker inspect "$CONTAINER" >/dev/null 2>&1 || die "Container $CONTAINER not found (docker ps lists the running ones)."
mkdir -p "$OUT"

if curl -fsS --max-time 3 http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  say "WARNING: the app on this machine is still answering on port 3000."
  say "         Anything saved after this export will not reach the new server."
fi

say "Exporting from $CONTAINER ..."
docker exec "$CONTAINER" sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$OUT/$FILE"
[ -s "$OUT/$FILE" ] || die "The export is empty."

# A dump that cannot be listed cannot be restored.
docker exec -i "$CONTAINER" pg_restore --list < "$OUT/$FILE" >/dev/null || die "The dump could not be read back; do not use it."

say "Written: $OUT/$FILE ($(du -h "$OUT/$FILE" | cut -f1))"
if command -v sha256sum >/dev/null; then say "SHA-256: $(sha256sum "$OUT/$FILE" | cut -d' ' -f1)  (compare on the new server)"; fi
say "Counts to expect after the restore:"
psql_c "select 'organizations ' || count(*) from \"Organization\"
  union all select 'platform organizations ' || count(*) from \"Organization\" where \"isPlatform\"
  union all select 'users ' || count(*) from \"User\"
  union all select 'customers ' || count(*) from \"Customer\"
  union all select 'network assets ' || count(*) from \"Asset\"
  union all select 'monitored devices ' || count(*) from \"NmsDevice\"
  union all select 'ONTs ' || count(*) from \"NmsOnt\"
  union all select 'migrations ' || count(*) from _prisma_migrations where finished_at is not null" | sed 's/^/    /'
say "Next: copy the file to the new server and run scripts/move-restore.sh <file> there."
