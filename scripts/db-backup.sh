#!/bin/sh
# ThinkNet FiberOps database backups. Runs inside the "backup" service
# (postgis image, so pg_dump matches the server version).
#
#   (no argument) / loop   back up every day at BACKUP_AT (HH:MM, in TZ), or as soon as
#                          possible after a missed time (computer off or asleep); on
#                          BACKUP_RESTORE_TEST_DAY (or when the last test is over 7 days
#                          old) also restore-test that backup
#   once                   back up now and exit
#   verify [file]          restore a backup (default: newest) into a scratch
#                          database, check it, drop the scratch database
#   plan                   (testing) read backup names on stdin, print the ones
#                          the retention rules would delete
#
# Connection comes from PGHOST / PGUSER / PGPASSWORD / PGDATABASE.
# Backups are written to /backups as fiberops-<UTC time>.dump (pg_dump custom
# format) with a .sha256 file. Kept: the newest of each of the last
# BACKUP_KEEP_DAILY days, BACKUP_KEEP_WEEKLY weeks and BACKUP_KEEP_MONTHLY months.
#
# Second location: when BACKUP_COPY_TO is set (a directory inside this container,
# mounted from another disk or a cloud-synced folder), each backup is copied
# there and the copy is checked against the checksum; with BACKUP_COPY_PASSPHRASE
# the copy is encrypted (gpg, AES-256) as .dump.gpg. The same retention applies
# there. BACKUP_COPY_COMMAND (if set) is still run with the new file as $1.
#
# Every backup and restore test is recorded in the database ("BackupRun"), so the
# platform console shows the last good backup and the notifier can raise an alert.
set -eu
umask 077

DIR=/backups
AT=${BACKUP_AT:-01:30}
KEEP_DAILY=${BACKUP_KEEP_DAILY:-7}
KEEP_WEEKLY=${BACKUP_KEEP_WEEKLY:-4}
KEEP_MONTHLY=${BACKUP_KEEP_MONTHLY:-6}
# ISO day of week (1 = Monday ... 7 = Sunday) for the weekly restore test; "off" for none.
TEST_DAY=${BACKUP_RESTORE_TEST_DAY:-7}
COPY_TO=${BACKUP_COPY_TO:-}

log() { echo "[backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
now_utc() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# record KIND OK STARTED FILE BYTES SHA256 COPY_OK DETAIL COUNTS_JSON
# Writes one "BackupRun" row. Never fails the backup itself (older schema, database down).
record() {
  psql -X -q -v ON_ERROR_STOP=1 \
    -v kind="$1" -v ok="$2" -v started="$3" -v file="$4" -v bytes="$5" -v sha="$6" \
    -v copy_ok="$7" -v detail="$8" -v counts="$9" >/dev/null 2>&1 <<'SQL' || log "Could not record this run in the database (the backup itself is unaffected)."
INSERT INTO "BackupRun" ("kind", "ok", "startedAt", "finishedAt", "file", "bytes", "sha256", "copyOk", "detail", "counts")
VALUES (:'kind', :'ok'::boolean, :'started'::timestamptz, now(), NULLIF(:'file', ''), NULLIF(:'bytes', '')::bigint,
        NULLIF(:'sha', ''), NULLIF(:'copy_ok', '')::boolean, NULLIF(:'detail', ''), NULLIF(:'counts', '')::jsonb);
SQL
}

# Retention: read fiberops-<stamp>.dump[.gpg] names (any order) on stdin, print
# those to delete. Newest per day for KEEP_DAILY days, per ISO week for
# KEEP_WEEKLY weeks, per month for KEEP_MONTHLY months; a file kept by any rule stays.
plan() {
  tmp=$(mktemp -d)
  tr -d '\r' | grep -E '^fiberops-[0-9]{8}T[0-9]{6}Z\.dump(\.gpg)?$' | sort -r > "$tmp/names" || true
  # ISO week of every file in one call to date (one line per name, same order).
  cut -c10-17 "$tmp/names" | date -u -f - +%G-%V > "$tmp/weeks"
  paste -d' ' "$tmp/names" "$tmp/weeks" | awk -v kd="$KEEP_DAILY" -v kw="$KEEP_WEEKLY" -v km="$KEEP_MONTHLY" '
    NF == 2 {
      d = substr($1, 10, 8); m = substr($1, 10, 6); keep = 0
      if (!(d in day))     { day[d] = 1;     nd++; if (nd <= kd) keep = 1 }
      if (!($2 in week))   { week[$2] = 1;   nw++; if (nw <= kw) keep = 1 }
      if (!(m in month))   { month[m] = 1;   nm++; if (nm <= km) keep = 1 }
      if (!keep) print $1
    }'
  rm -rf "$tmp"
}

# prune DIR: apply the retention rules to the backups in DIR.
prune() {
  ls -1 "$1" 2>/dev/null | plan | while read -r old; do
    rm -f "$1/$old" "$1/$old.sha256"; log "Removed old backup $1/$old"
  done
}

# copy_off FILE SHA256: copy to COPY_TO (encrypted when a passphrase is set) and check the copy.
copy_off() {
  src=$1; sha=$2; name=$(basename "$src")
  mkdir -p "$COPY_TO" || return 1
  if [ -n "${BACKUP_COPY_PASSPHRASE:-}" ]; then
    dest="$COPY_TO/$name.gpg"
    printf '%s' "$BACKUP_COPY_PASSPHRASE" | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 0 \
      --symmetric --cipher-algo AES256 -o "$dest.partial" "$src" || { rm -f "$dest.partial"; return 1; }
    got=$(printf '%s' "$BACKUP_COPY_PASSPHRASE" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 \
      --decrypt "$dest.partial" 2>/dev/null | sha256sum | cut -d' ' -f1)
  else
    dest="$COPY_TO/$name"
    cp "$src" "$dest.partial" || { rm -f "$dest.partial"; return 1; }
    got=$(sha256sum "$dest.partial" | cut -d' ' -f1)
  fi
  [ "$got" = "$sha" ] || { rm -f "$dest.partial"; log "Copy did not match the backup's checksum."; return 1; }
  mv "$dest.partial" "$dest"
  echo "$sha  $name" > "$dest.sha256"
  prune "$COPY_TO"
}

backup_once() {
  started=$(now_utc)
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  file="$DIR/fiberops-$stamp.dump"
  log "Starting backup of database \"$PGDATABASE\" to $file"
  if ! pg_dump -Fc -f "$file.partial"; then
    rm -f "$file.partial"; log "FAILED: pg_dump error"
    record BACKUP false "$started" "" "" "" "" "pg_dump failed" ""; return 1
  fi
  # A dump that pg_restore cannot list is not a backup.
  if ! pg_restore --list "$file.partial" >/dev/null; then
    rm -f "$file.partial"; log "FAILED: dump is not readable"
    record BACKUP false "$started" "" "" "" "" "The dump could not be read back" ""; return 1
  fi
  mv "$file.partial" "$file"
  (cd "$DIR" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256")
  sha=$(cut -d' ' -f1 "$file.sha256")
  bytes=$(wc -c < "$file" | tr -d ' ')
  log "OK $(du -h "$file" | cut -f1) $file"
  prune "$DIR"

  copy_ok=""; detail=""; status=0
  if [ -n "$COPY_TO" ]; then
    if copy_off "$file" "$sha"; then copy_ok=true; log "Copied to $COPY_TO${BACKUP_COPY_PASSPHRASE:+ (encrypted)}"
    else copy_ok=false; detail="Copy to the second location failed"; status=1; log "FAILED: copy to $COPY_TO (the local backup is still kept)"; fi
  fi
  if [ -n "${BACKUP_COPY_COMMAND:-}" ]; then
    if sh -c "$BACKUP_COPY_COMMAND" copy-off "$file"; then
      log "Copy-off command OK"; [ -n "$copy_ok" ] || copy_ok=true
    else
      copy_ok=false; detail="Copy-off command failed"; status=1; log "FAILED: copy-off command exited non-zero (the local backup is still kept)"
    fi
  fi
  record BACKUP true "$started" "$(basename "$file")" "$bytes" "$sha" "$copy_ok" "$detail" ""
  date -u +%Y-%m-%dT%H:%M:%SZ > "$DIR/last-success"
  LAST_FILE=$file
  return $status
}

# count DB TABLE: rows in a table, or "missing".
count() { psql -X -d "$1" -tAc "SELECT count(*) FROM \"$2\"" 2>/dev/null || echo missing; }

verify() {
  started=$(now_utc)
  file=${1:-$(ls -1 "$DIR"/fiberops-*.dump 2>/dev/null | sort -r | head -n 1)}
  [ -n "$file" ] && [ -f "$file" ] || { log "No backup found to verify."; record RESTORE_TEST false "$started" "" "" "" "" "No backup found to test" ""; return 1; }
  name=$(basename "$file")
  if [ -f "$file.sha256" ]; then
    (cd "$(dirname "$file")" && sha256sum -c "$name.sha256" >/dev/null) || {
      log "FAILED: checksum mismatch for $file"; record RESTORE_TEST false "$started" "$name" "" "" "" "The file does not match its checksum" ""; return 1; }
  fi
  scratch="fiberops_restore_check_$(date -u +%Y%m%d%H%M%S)"
  log "Restoring $name into scratch database $scratch"
  createdb "$scratch" || { log "FAILED: could not create the scratch database"; record RESTORE_TEST false "$started" "$name" "" "" "" "Could not create a scratch database" ""; return 1; }
  status=0; detail=""; json=""
  if pg_restore --no-owner --exit-on-error -d "$scratch" "$file" >/dev/null; then
    # The restored copy must have every migration the live database has, and data in the main tables.
    for table in _prisma_migrations Organization User Customer Subscription Asset FieldJob AuditEvent; do
      restored=$(count "$scratch" "$table"); live=$(count "$PGDATABASE" "$table")
      printf '  %-20s %s (live now %s)\n' "$table" "$restored" "$live"
      case "$restored" in *[!0-9]*|"") v="null" ;; *) v=$restored ;; esac
      json="$json${json:+,}\"$table\":$v"
      if [ "$restored" = missing ] && [ "$live" != missing ]; then status=1; detail="Table $table is missing from the restored copy"
      elif [ "$table" = _prisma_migrations ] && [ "$restored" != "$live" ]; then status=1; detail="The restored copy has $restored migrations, the live database $live"
      elif [ "$restored" = 0 ] && [ "$live" != 0 ] && [ "$live" != missing ]; then status=1; detail="Table $table is empty in the restored copy"
      fi
    done
  else
    status=1; detail="pg_restore reported errors"
  fi
  dropdb "$scratch" || log "Could not drop scratch database $scratch; drop it by hand."
  if [ $status = 0 ]; then log "Restore test OK"; else log "FAILED: $detail"; fi
  ok=true; [ $status = 0 ] || ok=false
  record RESTORE_TEST "$ok" "$started" "$name" "$(wc -c < "$file" | tr -d ' ')" "" "" "$detail" "{$json}"
  return $status
}

# epoch SECONDS of an ISO time stored in a marker file (0 when missing or unreadable).
marker_time() {
  [ -f "$1" ] || { echo 0; return; }
  date -u -d "$(tr -d '\r\n' < "$1")" +%s 2>/dev/null || echo 0
}

# The most recent scheduled time: today's BACKUP_AT, or yesterday's when that has not come yet.
last_scheduled() {
  now=$(date +%s)
  t=$(date -d "today $AT" +%s)
  [ "$t" -le "$now" ] || t=$(date -d "yesterday $AT" +%s)
  echo "$t"
}

# A backup is due when the last good one is older than the most recent scheduled time. This
# catches up a night missed while the computer was off or asleep (a single long sleep does not).
backup_due() { [ "$(marker_time "$DIR/last-success")" -lt "$(last_scheduled)" ]; }

# The weekly restore test: on TEST_DAY, or when the last one is more than 7 days old (missed day).
restore_test_due() {
  [ "$TEST_DAY" != off ] || return 1
  [ "$(date +%u)" = "$TEST_DAY" ] && return 0
  [ $(( $(date +%s) - $(marker_time "$DIR/last-restore-test") )) -gt $((7 * 86400)) ]
}

loop() {
  case "$AT" in [0-2][0-9]:[0-5][0-9]) ;; *) log "Invalid BACKUP_AT=\"$AT\" (expected HH:MM)"; exit 1 ;; esac
  case "$TEST_DAY" in [1-7]|off) ;; *) log "Invalid BACKUP_RESTORE_TEST_DAY=\"$TEST_DAY\" (1-7 or off)"; exit 1 ;; esac
  log "Scheduled daily at $AT (${TZ:-UTC}); keeping $KEEP_DAILY daily, $KEEP_WEEKLY weekly, $KEEP_MONTHLY monthly in $DIR${COPY_TO:+, copied to $COPY_TO}${BACKUP_COPY_PASSPHRASE:+ (encrypted)}; restore test on day $TEST_DAY."
  log "Last good backup: $(cat "$DIR/last-success" 2>/dev/null || echo none). A missed backup runs as soon as this service is running again."
  trap 'log "Stopping."; exit 0' TERM INT
  # Checked every BACKUP_CHECK_S (default 5 min) rather than one long sleep, so the schedule
  # survives the computer sleeping. A failed attempt is retried after BACKUP_RETRY_S (1 h).
  check_s=${BACKUP_CHECK_S:-300}; retry_s=${BACKUP_RETRY_S:-3600}; not_before=0
  while :; do
    if [ "$(date +%s)" -ge "$not_before" ] && backup_due; then
      LAST_FILE=""
      if ! backup_once; then
        not_before=$(( $(date +%s) + retry_s ))
        log "Backup not fully done; trying again in $((retry_s / 60)) min."
      fi
      if [ -n "$LAST_FILE" ] && restore_test_due; then
        verify "$LAST_FILE" && now_utc > "$DIR/last-restore-test" || true
      fi
    fi
    sleep "$check_s" & wait $!
  done
}

case "${1:-loop}" in
  plan) plan ;;
  loop) mkdir -p "$DIR"; loop ;;
  once) mkdir -p "$DIR"; LAST_FILE=""; backup_once ;;
  verify) verify "${2:-}" && now_utc > "$DIR/last-restore-test" ;;
  *) echo "Usage: db-backup.sh [loop|once|verify [file]|plan]" >&2; exit 2 ;;
esac
