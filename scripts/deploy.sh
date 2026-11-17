#!/usr/bin/env bash
# ThinkNet FiberOps deployment (Docker Compose, single server).
#
#   scripts/deploy.sh               build and deploy the current checkout
#   scripts/deploy.sh --rollback    switch back to the previously deployed image
#   scripts/deploy.sh --status      show deployed versions and health
#   scripts/deploy.sh --backup-now  take a database backup now (same as the nightly one)
#
# Never writes .env. Before each deploy it checks .env, takes a database backup
# (backups/pre-deploy-<version>.dump), builds an image tagged with the deploy
# time, starts the stack (the one-shot "migrate" service runs migrations first;
# the app and workers wait for it) and waits for /api/health.
#
# Rolling back switches containers to the previous image. Database migrations
# are not reversed automatically; if a migration must be undone, restore the
# pre-deploy backup (see docs/operations.md).
set -euo pipefail
cd "$(dirname "$0")/.."

STATE_DIR=.deploy
mkdir -p "$STATE_DIR"

say() { printf '\033[1m[deploy]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[deploy] %s\033[0m\n' "$*" >&2; exit 1; }
env_value() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/\r$//"; }

backup_dir() { local d; d=$(env_value BACKUP_DIR || true); echo "${d:-./backups}"; }
app_port() { local p; p=$(env_value APP_PORT || true); echo "${p:-3000}"; }

wait_healthy() {
  local url="http://127.0.0.1:$(app_port)/api/health"
  say "Waiting for $url ..."
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then say "Healthy."; return 0; fi
    sleep 3
  done
  docker compose ps
  docker compose logs --tail 40 app migrate || true
  die "The app did not become healthy within 3 minutes."
}

preflight() {
  [ -f .env ] || die ".env not found. Copy .env.example to .env and fill in the secrets."
  local secret; secret=$(env_value SESSION_SECRET || true)
  [ "${#secret}" -ge 32 ] || die "SESSION_SECRET must be at least 32 characters."
  local pg; pg=$(env_value POSTGRES_PASSWORD || true)
  if [ -z "$pg" ] || [ "$pg" = "fiberops-local" ]; then
    [ "${ALLOW_DEFAULT_DB_PASSWORD:-}" = "true" ] || die "Set POSTGRES_PASSWORD in .env (not the development default). For a local trial, run with ALLOW_DEFAULT_DB_PASSWORD=true."
  fi
  if [ "$(env_value P5_WEBHOOKS_ENABLED || true)" = "true" ] && [ -z "$(env_value WEBHOOK_SECRET_KEY || true)" ]; then
    die "P5_WEBHOOKS_ENABLED is true: set WEBHOOK_SECRET_KEY (openssl rand -base64 32) so webhook secrets do not depend on SESSION_SECRET."
  fi
  [ "$(env_value SEED_DEMO_DATA || true)" = "true" ] && say "WARNING: SEED_DEMO_DATA=true creates demo accounts with a shared password. Use only for demos."
  [ "$(env_value WEBHOOK_ALLOW_PRIVATE_TARGETS || true)" = "true" ] && die "WEBHOOK_ALLOW_PRIVATE_TARGETS=true is for local testing only."
  command -v curl >/dev/null || die "curl is required."
}

backup_before_deploy() {
  local version=$1
  if docker compose ps --status running --services 2>/dev/null | grep -qx database; then
    local dir; dir=$(backup_dir); mkdir -p "$dir"
    local file="$dir/pre-deploy-$version.dump"
    say "Backing up the database to $file ..."
    docker compose exec -T database pg_dump -U fiberops -d fiberops -Fc > "$file"
    [ -s "$file" ] || die "Backup is empty; not deploying."
  else
    say "Database not running yet (first deployment); no backup taken."
  fi
}

deploy() {
  preflight
  local version previous
  version=$(date -u +%Y%m%d%H%M%S)
  previous=$(cat "$STATE_DIR/current" 2>/dev/null || true)
  backup_before_deploy "$version"
  say "Building image thinknet-fiberops:$version ..."
  APP_VERSION=$version docker compose build
  say "Starting the stack (migrations run first) ..."
  APP_VERSION=$version docker compose up -d --remove-orphans
  wait_healthy
  [ -n "$previous" ] && echo "$previous" > "$STATE_DIR/previous"
  echo "$version" > "$STATE_DIR/current"
  say "Deployed $version.${previous:+ Roll back with: scripts/deploy.sh --rollback (to $previous).}"
}

rollback() {
  local previous; previous=$(cat "$STATE_DIR/previous" 2>/dev/null || true)
  [ -n "$previous" ] || die "No previous deployment recorded."
  docker image inspect "thinknet-fiberops:$previous" >/dev/null 2>&1 || die "Image thinknet-fiberops:$previous is no longer present."
  say "Rolling back to $previous (database is left as it is) ..."
  APP_VERSION=$previous docker compose up -d --no-build app sla-notification-worker p5-nightly-worker webhook-worker
  wait_healthy
  cp "$STATE_DIR/current" "$STATE_DIR/rolled-back-from" 2>/dev/null || true
  echo "$previous" > "$STATE_DIR/current"
  rm -f "$STATE_DIR/previous"
  say "Rolled back to $previous. If the failed release changed the database incompatibly, restore its pre-deploy backup (docs/operations.md)."
}

status() {
  say "Current: $(cat "$STATE_DIR/current" 2>/dev/null || echo none)   Previous: $(cat "$STATE_DIR/previous" 2>/dev/null || echo none)"
  docker compose ps
  curl -fsS --max-time 5 "http://127.0.0.1:$(app_port)/api/health" && echo || say "Health check failed."
}

case "${1:-}" in
  "") deploy ;;
  --rollback) rollback ;;
  --status) status ;;
  --backup-now) docker compose run --rm backup once ;;
  *) die "Usage: scripts/deploy.sh [--rollback|--status|--backup-now]" ;;
esac
