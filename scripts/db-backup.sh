#!/bin/sh
# ThinkNet FiberOps database backups. Runs inside the "backup" service
# (postgis image, so pg_dump matches the server version).
#
#   (no argument) / loop   back up every day at BACKUP_AT (HH:MM, in TZ)
#   once                   back up now and exit
#   verify [file]          restore a backup (default: newest) into a scratch
#                          database, print row counts, drop the scratch database
#
# Connection comes from PGHOST / PGUSER / PGPASSWORD / PGDATABASE.
# Backups are written to /backups as fiberops-<UTC time>.dump (pg_dump custom
# format) with a .sha256 file; only the newest BACKUP_KEEP are kept.
# After each successful backup, BACKUP_COPY_COMMAND (if set) is run with the
# new file's path as $1, e.g.  cp "$1" /offsite/
set -eu
umask 077

DIR=/backups
KEEP=${BACKUP_KEEP:-14}
AT=${BACKUP_AT:-01:30}

log() { echo "[backup] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

backup_once() {
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  file="$DIR/fiberops-$stamp.dump"
  log "Starting backup of database \"$PGDATABASE\" to $file"
  if ! pg_dump -Fc -f "$file.partial"; then
    rm -f "$file.partial"; log "FAILED: pg_dump error"; return 1
  fi
  # A dump that pg_restore cannot list is not a backup.
  if ! pg_restore --list "$file.partial" >/dev/null; then
    rm -f "$file.partial"; log "FAILED: dump is not readable"; return 1
  fi
  mv "$file.partial" "$file"
  (cd "$DIR" && sha256sum "$(basename "$file")" > "$(basename "$file").sha256")
  log "OK $(du -h "$file" | cut -f1) $file"

  # Retention: keep the newest $KEEP dumps (names sort by time).
  ls -1 "$DIR"/fiberops-*.dump 2>/dev/null | sort -r | tail -n +"$((KEEP + 1))" | while read -r old; do
    rm -f "$old" "$old.sha256"; log "Removed old backup $(basename "$old")"
  done

  if [ -n "${BACKUP_COPY_COMMAND:-}" ]; then
    if sh -c "$BACKUP_COPY_COMMAND" copy-off "$file"; then
      log "Copy-off OK"
    else
      log "FAILED: copy-off command exited non-zero (the local backup is still kept)"; return 1
    fi
  fi
  date -u +%Y-%m-%dT%H:%M:%SZ > "$DIR/last-success"
}

verify() {
  file=${1:-$(ls -1 "$DIR"/fiberops-*.dump 2>/dev/null | sort -r | head -n 1)}
  [ -n "$file" ] && [ -f "$file" ] || { log "No backup found to verify."; return 1; }
  if [ -f "$file.sha256" ]; then
    (cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" >/dev/null) || { log "FAILED: checksum mismatch for $file"; return 1; }
  fi
  scratch="fiberops_restore_check_$(date -u +%Y%m%d%H%M%S)"
  log "Restoring $(basename "$file") into scratch database $scratch"
  createdb "$scratch"
  status=0
  if pg_restore --no-owner -d "$scratch" "$file"; then
    for table in Organization User Project Asset Incident Customer ProjectCloseout AuditEvent; do
      count=$(psql -d "$scratch" -tAc "SELECT count(*) FROM \"$table\"" 2>/dev/null || echo "missing")
      printf '  %-16s %s\n' "$table" "$count"
    done
    log "Restore OK"
  else
    log "FAILED: pg_restore reported errors"; status=1
  fi
  dropdb "$scratch"
  return $status
}

seconds_until_next_run() {
  now=$(date +%s)
  next=$(date -d "today $AT" +%s)
  [ "$next" -gt "$now" ] || next=$(date -d "tomorrow $AT" +%s)
  echo $((next - now))
}

loop() {
  case "$AT" in [0-2][0-9]:[0-5][0-9]) ;; *) log "Invalid BACKUP_AT=\"$AT\" (expected HH:MM)"; exit 1 ;; esac
  log "Scheduled daily at $AT (${TZ:-UTC}), keeping $KEEP backups in $DIR${BACKUP_COPY_COMMAND:+, with copy-off}."
  trap 'log "Stopping."; exit 0' TERM INT
  while :; do
    wait_s=$(seconds_until_next_run)
    log "Next backup in $((wait_s / 3600))h $((wait_s % 3600 / 60))m"
    sleep "$wait_s" & wait $!
    backup_once || log "Backup failed; will try again at the next scheduled time."
  done
}

mkdir -p "$DIR"
case "${1:-loop}" in
  loop) loop ;;
  once) backup_once ;;
  verify) verify "${2:-}" ;;
  *) echo "Usage: db-backup.sh [loop|once|verify [file]]" >&2; exit 2 ;;
esac
