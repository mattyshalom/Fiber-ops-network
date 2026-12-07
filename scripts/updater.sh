#!/usr/bin/env bash
# ThinkNet FiberOps updater (docs/p14-updates.md, U2). Runs on the server, outside the app, as a
# systemd service. The app only shows releases and records an administrator's request; this script
# does the work:
#
#   - Once a day (or when an administrator presses "Check now") it downloads ThinkNet's release
#     list, checks its Ed25519 signature against the ThinkNet public key on this server, and writes
#     the releases into the database (AppRelease). An unsigned or altered list is refused.
#   - When an update is due (AppUpdate SCHEDULED and its time has come) it:
#       1. checks the signature again and takes the image for that version from the signed list
#          (never from the database), pinned by digest;
#       2. downloads the image (nothing has changed yet if this fails);
#       3. stops the app and workers, and backs up the database;
#       4. starts the new version (database migrations run first) and waits for the health check;
#       5. if anything fails after step 3: restores the backup, starts the previous version again
#          and records the update as ROLLED_BACK.
#     Progress is written to AppUpdate, so the Updates screen follows it.
#
#   scripts/updater.sh run          the service loop (systemd runs this)
#   scripts/updater.sh check        read the release list once now
#   scripts/updater.sh status       what is installed, the updater's state, the last update
#   sudo scripts/updater.sh install    install and start the systemd service (fiberops-updater)
#   sudo scripts/updater.sh uninstall  stop and remove it
#
# Settings (.env): FIBEROPS_RELEASES_URL (default: ThinkNet's public release list),
# FIBEROPS_REGISTRY_USER / FIBEROPS_REGISTRY_TOKEN (the pull-only key ThinkNet gives this site),
# FIBEROPS_RELEASE_KEY (default scripts/release-signing.pub.pem). Needs docker, curl, openssl 3.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)

STATE_DIR=.deploy
IMAGE_NAME=thinknet-fiberops
LOOP_S=${UPDATER_LOOP_S:-30}
CHECK_EVERY_S=${UPDATER_CHECK_EVERY_S:-86400}
HEALTH_WAIT_S=${UPDATER_HEALTH_WAIT_S:-240}
DEFAULT_RELEASES_URL=https://raw.githubusercontent.com/mattyshalom/fiberops-releases/main/releases.json

log() { echo "[updater] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }
die() { log "ERROR: $*" >&2; exit 1; }
env_value() { [ -f .env ] && grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/\r$//" || true; }
setting() { local v; v=$(env_value "$1"); echo "${v:-$2}"; }
backup_dir() { setting BACKUP_DIR ./backups; }
app_port() { setting APP_PORT 3000; }
dc() { docker compose "$@"; }

# psql in the database container. SQL on stdin; values only through -v name=value and :'name'.
db() { dc exec -T database psql -X -q -v ON_ERROR_STOP=1 -U fiberops -d fiberops -tA "$@"; }
db_ok() { db -c "SELECT 1" >/dev/null 2>&1; }

state_set() { db -v k="updater.$1" -v v="$2" >/dev/null <<'SQL'
INSERT INTO "NmsWorkerState" ("key", "value", "updatedAt") VALUES (:'k', :'v', now())
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now();
SQL
}
state_get() { db -v k="updater.$1" <<'SQL'
SELECT "value" FROM "NmsWorkerState" WHERE "key" = :'k';
SQL
}
state_del() { db -v k="updater.$1" >/dev/null <<'SQL'
DELETE FROM "NmsWorkerState" WHERE "key" = :'k';
SQL
}

# --- The signed release list -----------------------------------------------------------------

# fetch_verified DIR: download releases.json and its signature into DIR and check the signature.
# Prints a reason and returns 1 when it cannot be trusted.
fetch_verified() {
  local dir=$1 url key
  url=$(setting FIBEROPS_RELEASES_URL "$DEFAULT_RELEASES_URL")
  key=$(setting FIBEROPS_RELEASE_KEY scripts/release-signing.pub.pem)
  [ -f "$key" ] || { echo "ThinkNet's release key is missing on this server ($key)."; return 1; }
  curl -fsSL --max-time 30 "$url" -o "$dir/releases.json" 2>/dev/null || { echo "Could not download the release list."; return 1; }
  curl -fsSL --max-time 30 "$url.sig" -o "$dir/releases.sig.b64" 2>/dev/null || { echo "Could not download the release list's signature."; return 1; }
  base64 -d "$dir/releases.sig.b64" > "$dir/releases.sig" 2>/dev/null || { echo "The signature is not readable."; return 1; }
  openssl pkeyutl -verify -pubin -inkey "$key" -rawin -in "$dir/releases.json" -sigfile "$dir/releases.sig" >/dev/null 2>&1 \
    || { echo "The release list's signature does not match ThinkNet's key; it was ignored."; return 1; }
}

# store_releases FILE: upsert the (verified) list into AppRelease. Malformed entries are skipped.
store_releases() {
  db -v manifest="$(cat "$1")" <<'SQL'
WITH m AS (SELECT :'manifest'::jsonb AS j)
INSERT INTO "AppRelease" ("version", "publishedAt", "severity", "notes", "image", "minFrom")
SELECT r->>'version', (r->>'publishedAt')::timestamptz,
       CASE WHEN r->>'severity' = 'RECOMMENDED' THEN 'RECOMMENDED' ELSE 'NORMAL' END,
       CASE WHEN jsonb_typeof(r->'notes') = 'array' THEN r->'notes' ELSE '[]'::jsonb END,
       r->>'image', NULLIF(r->>'minFrom', '')
FROM m, jsonb_array_elements(CASE WHEN m.j->>'product' = 'fiberops' AND jsonb_typeof(m.j->'releases') = 'array' THEN m.j->'releases' ELSE '[]'::jsonb END) r
WHERE (r->>'version') ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'
  AND (r->>'image') ~ '^[a-z0-9.-]+(:[0-9]{1,5})?(/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$'
  AND (r->>'publishedAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
ON CONFLICT ("version") DO UPDATE SET "publishedAt" = EXCLUDED."publishedAt", "severity" = EXCLUDED."severity",
  "notes" = EXCLUDED."notes", "image" = EXCLUDED."image", "minFrom" = EXCLUDED."minFrom";
SQL
}

# image_in FILE VERSION: the image for a version in the verified list (empty when absent).
image_in() {
  db -v manifest="$(cat "$1")" -v ver="$2" <<'SQL'
SELECT r->>'image' FROM jsonb_array_elements((:'manifest'::jsonb)->'releases') r
WHERE r->>'version' = :'ver' AND (r->>'image') ~ '^[a-z0-9.-]+(:[0-9]{1,5})?(/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$' LIMIT 1;
SQL
}

check() {
  local tmp reason
  tmp=$(mktemp -d)
  if reason=$(fetch_verified "$tmp"); then
    if store_releases "$tmp/releases.json" >/dev/null; then
      state_set checkedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)"; state_del checkError; log "Release list checked."
    else
      state_set checkError "The release list could not be read."; log "Release list could not be stored."
    fi
  else
    state_set checkError "$reason"; log "Check failed: $reason"
  fi
  state_del checkRequested || true
  # A failed check is tried again in an hour, a good one tomorrow.
  if [ -n "$(state_get checkError 2>/dev/null)" ]; then echo $(( $(date +%s) - CHECK_EVERY_S + 3600 )); else date +%s; fi > "$STATE_DIR/updater-checked"
  rm -rf "$tmp"
}

# --- Carrying out an update ----------------------------------------------------------------------

UPDATE_ID=""
step() {
  log "$1"
  [ -n "$UPDATE_ID" ] || return 0
  db -v id="$UPDATE_ID" -v t="$1" >/dev/null <<'SQL' || true
UPDATE "AppUpdate" SET "step" = :'t',
  "log" = "log" || jsonb_build_array(jsonb_build_object('at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'text', :'t'))
WHERE "id" = :'id'::bigint;
SQL
}
finish() { # STATUS [ERROR]
  log "Update $UPDATE_ID: $1${2:+ ($2)}"
  db -v id="$UPDATE_ID" -v s="$1" -v e="${2:-}" >/dev/null <<'SQL' || log "Could not record the result in the database."
UPDATE "AppUpdate" SET "status" = :'s', "error" = NULLIF(:'e', ''), "step" = NULL, "finishedAt" = now() WHERE "id" = :'id'::bigint;
SQL
}

wait_healthy() { # by the clock; each failed try is logged with curl's reason
  local url="http://127.0.0.1:$(app_port)/api/health" until=$((SECONDS + HEALTH_WAIT_S)) out
  while [ "$SECONDS" -lt "$until" ]; do
    out=$(curl -fsS --max-time 5 "$url" 2>&1 >/dev/null) && return 0
    log "Not healthy yet: ${out:-no answer}"
    sleep 5
  done
  return 1
}

restore_backup() { # FILE
  local cid; cid=$(dc ps -q database)
  docker exec "$cid" dropdb -U fiberops --if-exists --force fiberops \
    && docker exec "$cid" createdb -U fiberops -T template0 -O fiberops fiberops \
    && docker exec -i "$cid" pg_restore -U fiberops -d fiberops --no-owner --no-privileges --exit-on-error < "$1"
}

# --- Sites installed from a release bundle (scripts/install.sh): no source, so each update also
# brings that version's compose file, scripts and settings template, taken out of its image.
is_bundle_site() { [ -f .fiberops-bundle ]; }
take_files() { # IMAGE DIR
  local cid rc; cid=$(docker create "$1" 2>/dev/null) || return 1
  docker cp "$cid:/opt/fiberops-bundle/." "$2" >/dev/null 2>&1; rc=$?
  docker rm "$cid" >/dev/null 2>&1; return $rc
}
put_files() { # DIR: copy its files over this folder's, each by rename (a running script keeps its copy)
  local f
  while IFS= read -r f; do
    mkdir -p "$(dirname "$f")" && cp -p "$1/$f" "$f.new.$$" && mv -f "$f.new.$$" "$f" || return 1
  done < <(cd "$1" && find . -type f)
}
keep_files() { # NEWDIR OLDDIR: copy this folder's current versions of NEWDIR's files into OLDDIR
  local f
  while IFS= read -r f; do
    [ -f "$f" ] || continue
    mkdir -p "$2/$(dirname "$f")" && cp -p "$f" "$2/$f" || return 1
  done < <(cd "$1" && find . -type f)
}

# perform VERSION FROM: every step checks its own result; nothing here relies on `set -e`.
perform() {
  local ver=$1 from=$2 tmp image reason services prev_image prev_tag backup

  step "Checking the release signature"
  tmp=$(mktemp -d)
  if ! reason=$(fetch_verified "$tmp"); then finish FAILED "$reason Nothing was changed."; rm -rf "$tmp"; return 1; fi
  image=$(image_in "$tmp/releases.json" "$ver"); rm -rf "$tmp"
  [ -n "$image" ] || { finish FAILED "Version $ver is not in ThinkNet's signed release list. Nothing was changed."; return 1; }

  step "Downloading FiberOps $ver"
  local user token; user=$(setting FIBEROPS_REGISTRY_USER ""); token=$(setting FIBEROPS_REGISTRY_TOKEN "")
  if [ -n "$token" ]; then
    printf '%s' "$token" | docker login "${image%%/*}" -u "${user:-fiberops}" --password-stdin >/dev/null 2>&1 \
      || { finish FAILED "This server's download key was refused. Ask ThinkNet for a new one. Nothing was changed."; return 1; }
  fi
  docker pull -q "$image" >/dev/null 2>&1 || { finish FAILED "The new version could not be downloaded. Nothing was changed."; return 1; }
  docker tag "$image" "$IMAGE_NAME:$ver" || { finish FAILED "The new version could not be prepared. Nothing was changed."; return 1; }

  # The app services running now (billing included when it is on), and the version they run.
  # docker ps by project label, so services behind a compose profile (billing) are seen too.
  local app_cid project
  app_cid=$(dc ps -q app 2>/dev/null || true)
  prev_image=$(docker inspect -f '{{.Config.Image}}' "$app_cid" 2>/dev/null || true)
  project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$app_cid" 2>/dev/null || true)
  services=$(docker ps --filter "label=com.docker.compose.project=$project" --format '{{.Label "com.docker.compose.service"}} {{.Image}}' \
    | awk -v p="$IMAGE_NAME:" 'index($2, p) == 1 && $1 != "migrate" {print $1}' | sort -u | tr '\n' ' ')
  prev_tag=${prev_image#"$IMAGE_NAME:"}
  if [ -z "$services" ] || [ -z "$prev_image" ] || [ "$prev_tag" = "$prev_image" ]; then
    finish FAILED "The app is not running normally right now, so it was not updated. Nothing was changed."; return 1
  fi

  local files_new="" files_old=""
  if is_bundle_site; then
    step "Preparing FiberOps $ver's files"
    files_new=$(mktemp -d); files_old=$(mktemp -d)
    if ! take_files "$IMAGE_NAME:$ver" "$files_new" || [ ! -f "$files_new/docker-compose.yml" ]        || ! dc -f "$files_new/docker-compose.yml" --project-directory "$ROOT" config -q >/dev/null 2>&1        || ! keep_files "$files_new" "$files_old"; then
      rm -rf "$files_new" "$files_old"
      finish FAILED "FiberOps $ver's files could not be read or do not fit this server's settings. Nothing was changed."; return 1
    fi
  fi

  step "Stopping the app and workers"
  # shellcheck disable=SC2086
  dc stop $services >/dev/null 2>&1 || true

  step "Backing up the database"
  mkdir -p "$(backup_dir)"
  backup="$(backup_dir)/pre-update-$from-to-$ver-$(date -u +%Y%m%dT%H%M%SZ).dump"
  if ! dc exec -T database pg_dump -U fiberops -d fiberops -Fc > "$backup" || [ ! -s "$backup" ] \
     || ! dc exec -T database pg_restore --list < "$backup" >/dev/null 2>&1; then
    # shellcheck disable=SC2086
    APP_VERSION=$prev_tag dc up -d --no-build $services >/dev/null 2>&1 || true
    rm -rf "$files_new" "$files_old"
    finish FAILED "The backup could not be made, so nothing was installed. The app was started again."; return 1
  fi

  if [ -n "$files_new" ]; then
    step "Installing FiberOps $ver's files"
    if ! put_files "$files_new"; then
      put_files "$files_old" || true
      # shellcheck disable=SC2086
      APP_VERSION=$prev_tag dc up -d --no-build $services >/dev/null 2>&1 || true
      rm -rf "$files_new" "$files_old"
      finish FAILED "FiberOps $ver's files could not be written (is the disk full?), so nothing was installed. The app was started again."; return 1
    fi
    # A new updater takes over once this update is finished (systemd restarts the service).
    cmp -s "$files_old/scripts/updater.sh" scripts/updater.sh || touch "$STATE_DIR/updater-restart"
  fi

  step "Installing FiberOps $ver (database changes run first)"
  # Every regular service (a new version may add one), then those running before (billing ones too).
  # shellcheck disable=SC2086
  if APP_VERSION=$ver dc up -d --no-build >/dev/null 2>&1 && APP_VERSION=$ver dc up -d --no-build $services >/dev/null 2>&1      && { step "Checking that FiberOps $ver works"; wait_healthy; }; then
    [ "$prev_tag" != "$ver" ] && echo "$prev_tag" > "$STATE_DIR/previous"
    echo "$ver" > "$STATE_DIR/current"
    rm -rf "$files_new" "$files_old"
    finish DONE
    log "Updated $from -> $ver. Backup kept: $backup"
    return 0
  fi

  # Failed after the backup: put everything back as it was.
  log "FiberOps $ver did not start. Putting $from back from $backup ..."
  dc logs --tail 40 migrate app > "$STATE_DIR/update-failed-$ver.log" 2>&1 || true
  # shellcheck disable=SC2086
  dc stop $services >/dev/null 2>&1 || true
  if [ -n "$files_old" ]; then
    put_files "$files_old" && rm -f "$STATE_DIR/updater-restart"
    rm -rf "$files_new" "$files_old"
  fi
  # --remove-orphans: services only the failed version has are stopped too.
  if restore_backup "$backup" >/dev/null 2>&1 && APP_VERSION=$prev_tag dc up -d --no-build --remove-orphans $services >/dev/null 2>&1 && wait_healthy; then
    # The restored database holds this update as it was before the backup; record the outcome again.
    step "FiberOps $ver did not start; the previous version and its data were put back"
    finish ROLLED_BACK "FiberOps $ver did not start correctly, so the previous version and its data were put back. Details: $STATE_DIR/update-failed-$ver.log on the server."
    return 1
  fi
  echo "Update to $ver failed and the automatic rollback failed. Restore it: APP_VERSION=$prev_tag bash scripts/move-restore.sh $backup --replace, then APP_VERSION=$prev_tag docker compose up -d." > "$STATE_DIR/ROLLBACK-FAILED"
  finish FAILED "The update and the automatic rollback both failed. The server needs attention: see $STATE_DIR/ROLLBACK-FAILED."
  return 1
}

# Claim the due update, if any: prints "id version fromVersion".
claim_due() {
  db <<'SQL'
UPDATE "AppUpdate" SET "status" = 'RUNNING', "startedAt" = now(), "step" = 'Starting'
WHERE "id" = (SELECT "id" FROM "AppUpdate" WHERE "status" = 'SCHEDULED' AND "runAt" <= now() ORDER BY "runAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING "id" || ' ' || "version" || ' ' || "fromVersion";
SQL
}

run_loop() {
  exec 9>"$STATE_DIR/updater.lock"
  flock -n 9 || die "Another updater is already running."
  log "Started. Release list: $(setting FIBEROPS_RELEASES_URL "$DEFAULT_RELEASES_URL"); checked every $((CHECK_EVERY_S / 3600)) h."
  # An update left RUNNING by a restart of this computer: say so rather than leave it spinning.
  db_ok && db >/dev/null <<'SQL' || true
UPDATE "AppUpdate" SET "status" = 'FAILED', "finishedAt" = now(), "step" = NULL,
  "error" = 'The updater was restarted during the update. Check the version on the Updates screen; the pre-update backup is in the backups folder.'
WHERE "status" = 'RUNNING';
SQL
  while :; do
    if db_ok; then
      state_set seenAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" || true
      local last; last=$(cat "$STATE_DIR/updater-checked" 2>/dev/null || echo 0)
      if [ $(( $(date +%s) - last )) -ge "$CHECK_EVERY_S" ] || [ -n "$(state_get checkRequested 2>/dev/null)" ]; then check || true; fi
      local due; due=$(claim_due 2>/dev/null || true)
      if [ -n "$due" ]; then
        set -- $due
        UPDATE_ID=$1
        log "Starting update $1: $3 -> $2"
        perform "$2" "$3" || true
        UPDATE_ID=""
        if [ -f "$STATE_DIR/updater-restart" ]; then
          rm -f "$STATE_DIR/updater-restart"
          log "This update brought a new updater; restarting to use it."
          exit 0
        fi
      fi
    else
      log "Database not reachable; waiting."
    fi
    sleep "$LOOP_S"
  done
}

status() {
  echo "Installed: $(cat "$STATE_DIR/current" 2>/dev/null || echo unknown)   Previous: $(cat "$STATE_DIR/previous" 2>/dev/null || echo none)"
  systemctl is-active fiberops-updater 2>/dev/null | sed 's/^/Service: /' || echo "Service: not installed"
  db_ok || { echo "Database: not reachable"; return 0; }
  echo "Last check: $(state_get checkedAt || true)   Error: $(state_get checkError || true)"
  db <<'SQL'
SELECT 'Last update: ' || "fromVersion" || ' -> ' || "version" || ' ' || "status" || COALESCE(' (' || "error" || ')', '') FROM "AppUpdate" ORDER BY "requestedAt" DESC LIMIT 1;
SQL
}

install() {
  [ "$(id -u)" = 0 ] || die "Run with sudo: sudo scripts/updater.sh install"
  local user=${SUDO_USER:-}
  [ -n "$user" ] && [ "$user" != root ] || die "Run it with sudo from the account that runs FiberOps (it must be in the docker group)."
  id -nG "$user" | tr ' ' '\n' | grep -qx docker || die "$user is not in the docker group: sudo usermod -aG docker $user, then sign in again."
  openssl version | grep -qE '^OpenSSL [3-9]' || die "OpenSSL 3 or newer is needed to check release signatures."
  command -v flock >/dev/null || die "flock is missing (package util-linux)."
  cat > /etc/systemd/system/fiberops-updater.service <<UNIT
[Unit]
Description=ThinkNet FiberOps updater (docs/p14-updates.md)
After=docker.service network-online.target
Wants=network-online.target
Requires=docker.service

[Service]
Type=simple
User=$user
WorkingDirectory=$ROOT
ExecStart=$ROOT/scripts/updater.sh run
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now fiberops-updater
  log "Installed and started. Follow it with: journalctl -u fiberops-updater -f"
}

uninstall() {
  [ "$(id -u)" = 0 ] || die "Run with sudo: sudo scripts/updater.sh uninstall"
  systemctl disable --now fiberops-updater 2>/dev/null || true
  rm -f /etc/systemd/system/fiberops-updater.service
  systemctl daemon-reload
  log "Removed. The app shows the updater as not running."
}

mkdir -p "$STATE_DIR"
case "${1:-}" in
  run) run_loop ;;
  check) check ;;
  status) status ;;
  install) install ;;
  uninstall) uninstall ;;
  *) echo "Usage: scripts/updater.sh run|check|status|install|uninstall" >&2; exit 2 ;;
esac
