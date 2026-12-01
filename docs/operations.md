# Operations guide

How to deploy, update, roll back and restore ThinkNet FiberOps on a single
server with Docker Compose. Everything runs from the project checkout.

## What runs

| Service | Role |
|---|---|
| `database` | PostgreSQL 16 + PostGIS. Port bound to `127.0.0.1` only. Data in the `fiberops-postgres` volume. |
| `migrate` | One-shot, runs on every deployment: applies migrations, creates the first administrator if missing, optionally loads demo data, then exits. |
| `app` | Web app and API on `APP_PORT` (default 3000). Health check: `GET /api/health`. |
| `sla-notification-worker` | Incident SLA alerts (WhatsApp) and reservation expiry. |
| `p5-nightly-worker` | Nightly degradation and SLA forecasts at `P5_NIGHTLY_AT` in `P5_TIME_ZONE`. |
| `webhook-worker` | Outbound webhook delivery and retries. |
| `nms-notifier` | Alarm alerts by e-mail, Telegram and WhatsApp, escalation, the Telegram bot, and team-chat mentions people have not seen. Idle unless `NMS_ENABLED=true` or `CHAT_ENABLED=true`. |
| `nms-poller` | Network monitoring: polls routers, switches and OLTs by ping and SNMP (see Network monitoring). Idle unless `NMS_ENABLED=true`. |
| `backup` | Nightly database dump, retention and optional copy-off (see Backups). |

The app and workers start only after `migrate` succeeds, so a failed migration
stops the release before new code serves traffic.

## First deployment

1. Install Docker with Compose, `curl`, and a TLS reverse proxy (Caddy, nginx or
   similar). Session cookies are marked `Secure`, so sign-in only works over HTTPS.
2. `cp .env.example .env`, then set at least:
   - `SESSION_SECRET` — `openssl rand -base64 48`
   - `POSTGRES_PASSWORD` — long random value. It is fixed when the database
     volume is first created; changing it later in `.env` does not change it in
     the database.
   - `BOOTSTRAP_ORG_NAME`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` —
     the first administrator. The password must satisfy the normal password
     policy; the administrator is prompted to change it after signing in.
   - `WEBHOOK_SECRET_KEY` if you enable webhooks — `openssl rand -base64 32`.
     Keep it with your backups: stored webhook signing secrets cannot be
     decrypted without it.
   - Leave `SEED_DEMO_DATA="false"`.
3. Run `scripts/deploy.sh`.
4. Point the reverse proxy at `127.0.0.1:APP_PORT` and sign in.
5. Remove `BOOTSTRAP_ADMIN_PASSWORD` from `.env` once the administrator has
   changed it. Bootstrap never changes an existing account, so leaving it in
   is harmless to the account but keeps a stale password on disk.

## Updating

```sh
git pull            # or copy in the new release
scripts/deploy.sh
```

The script:

1. checks `.env` (session secret length, non-default database password,
   webhook key when webhooks are on, no private webhook targets);
2. saves `backups/pre-deploy-<version>.dump` if the database is running;
3. builds `thinknet-fiberops:<version>` (UTC timestamp);
4. starts the stack — `migrate` runs first — and waits up to 3 minutes for
   `/api/health`;
5. records the version in `.deploy/current` and the old one in
   `.deploy/previous`.

`scripts/deploy.sh --status` shows the recorded versions, container states and
health.

## Rolling back

```sh
scripts/deploy.sh --rollback
```

This restarts the app and workers on the previous image. It does **not**
undo database migrations. Most migrations only add tables, columns and
indexes, and the previous version runs against the newer schema. Before
deploying, check the new `prisma/migrations/*/migration.sql` files for
`DROP`, `RENAME` or `ALTER ... TYPE`. If a release dropped or changed something
the previous version uses, restore that release's pre-deploy backup after
rolling back:

```sh
docker compose stop app sla-notification-worker p5-nightly-worker webhook-worker
docker compose exec -T database pg_restore -U fiberops -d fiberops --clean --if-exists \
  < backups/pre-deploy-<version>.dump
docker compose start app sla-notification-worker p5-nightly-worker webhook-worker
```

Everything written between the backup and the restore is lost; note the time
window and tell users.

Images are kept locally. Remove old ones occasionally with
`docker image ls thinknet-fiberops` and `docker image rm thinknet-fiberops:<old>`,
keeping at least the current and previous tags.

## Backups

The `backup` service dumps the database every day at `BACKUP_AT` (in
`P5_TIME_ZONE`, default 01:30) into `BACKUP_DIR` (default `./backups`):

- `fiberops-<UTC time>.dump` — `pg_dump` custom format, checked with
  `pg_restore --list` before it counts as a backup;
- `fiberops-<UTC time>.dump.sha256` — checksum, checked again before a restore;
- `last-success` — time of the last good backup.

Retention: the newest dump of each of the last `BACKUP_KEEP_DAILY` days (7),
`BACKUP_KEEP_WEEKLY` ISO weeks (4) and `BACKUP_KEEP_MONTHLY` months (6); a dump
kept by any rule stays. (`BACKUP_KEEP` is no longer used.) Pre-deploy dumps
(`pre-deploy-*.dump`) are not pruned automatically; delete old ones by hand.

On `BACKUP_RESTORE_TEST_DAY` (ISO day, default 7 = Sunday; `off` for none) that
night's dump is also restore-tested (`verify`, below).

Every backup and restore test is written to the `BackupRun` table. The platform
console (**Database backups**) shows the health and the last 30 runs, and the
notifier alerts the platform operator (Telegram, else e-mail) about failed
backups, failed copies, failed restore tests, and no good backup for 26 hours
(repeated daily). A server that never recorded a backup is not alerted about.

```sh
scripts/deploy.sh --backup-now               # back up now
docker compose run --rm backup verify        # restore the newest into a scratch DB
docker compose run --rm backup verify /backups/fiberops-20261115T013000Z.dump
docker compose logs backup                   # schedule, results, failures
```

`verify` restores into a temporary database, compares it with the live one
(same number of migrations; every main table present and, where the live one
has rows, not empty), prints row counts, and drops it again; it never writes
to the live database apart from its `BackupRun` record. It runs weekly by
itself; run it by hand after any change to the backup setup.

### Copying backups off the server

A backup on the same disk as the database does not survive losing that
server. Set `BACKUP_COPY_DIR` (a host directory: another disk, a NAS mount, a
cloud-synced folder); the service mounts it at `/offsite`, copies each new
dump there, checks the copy against the checksum and applies the same
retention there. With `BACKUP_COPY_PASSPHRASE` the copies are encrypted with
gpg (AES-256) as `.dump.gpg`; their `.sha256` is of the decrypted dump. Read
one with `gpg -d file.dump.gpg > file.dump`. A failed copy is recorded and
alerted; the local dump is kept.

`BACKUP_COPY_COMMAND` still works for anything else: it runs in the backup
container with the file path as `$1`, after the local dump succeeds, and is
not pruned; manage its retention at the destination.

The rest of this section describes the older way of mounting a target by hand.

Example: a NAS or USB disk mounted on the server at `/mnt/fiberops-offsite`.
Create `docker-compose.override.yml` next to `docker-compose.yml`:

```yaml
services:
  backup:
    volumes:
      - /mnt/fiberops-offsite:/offsite
```

and in `.env` (single quotes keep `$1` literal):

```sh
BACKUP_COPY_COMMAND='cp "$1" /offsite/'
```

For cloud storage, mount a directory synced by your provider's tool, or run
that tool from the server's own scheduler against `BACKUP_DIR`.

Also keep a copy of `.env` somewhere safe and separate: without
`WEBHOOK_SECRET_KEY` the webhook signing secrets in a restored database cannot
be decrypted, and without `SESSION_SECRET` everyone is signed out.

### Restoring the live database from a backup

```sh
docker compose stop app sla-notification-worker p5-nightly-worker webhook-worker
docker compose exec -T database pg_restore -U fiberops -d fiberops --clean --if-exists \
  < backups/fiberops-<time>.dump
docker compose start app sla-notification-worker p5-nightly-worker webhook-worker
```

Everything written after that backup was taken is lost.

## Demo and staging environments

Set `SEED_DEMO_DATA="true"` and `DEMO_PASSWORD` to load the synthetic demo
organization and its shared-password accounts (`admin@thinknet-demo.local` and
others). Each deployment re-applies the demo seed and resets those accounts to
`DEMO_PASSWORD`. Never enable this on a server holding real data.

## Network monitoring

Turn it on with `NMS_ENABLED=true` in `.env` and redeploy. Then, as an
administrator, open **Network monitoring**:

1. **Allowed networks**: list the management networks your equipment is on
   (e.g. `10.20.0.0/16`). The poller contacts nothing outside them.
2. **Add device** or **Import CSV** (template from the import panel).
3. Tick **History** on uplinks and other important ports to keep traffic graphs.

What the server needs:

- **Routes to the management network.** The `nms-poller` container uses the
  host's routing. Check from the host with `ping` and
  `snmpget -v2c -c <community> <ip> 1.3.6.1.2.1.1.5.0`.
- **Devices must accept SNMP from the server's address**: add it to each
  device's SNMP access list, with a read-only community or SNMPv3 user.
  UDP 161 must be open from the server to the devices.
- **MikroTik routers:** enable a read-only community limited to the server's
  address; steps in `docs/p7-nms.md` §14.
- **Stable `WEBHOOK_SECRET_KEY`.** SNMP credentials are encrypted with it (or
  with a key derived from `SESSION_SECRET` when it is empty). Changing it makes
  stored credentials unreadable; re-enter them afterwards.

Live updates (monitoring and team chat) use server-sent events on
`/api/live/stream` (`/api/nms/stream` is kept for older tabs). Behind a reverse
proxy, do not buffer those paths and allow idle connections of at least 60 s (the
app sends a heartbeat every 25 s). For nginx:

```nginx
location ~ ^/api/(live|nms)/stream$ {
    proxy_pass http://app:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_read_timeout 3600s;
}
```

If the stream is blocked, browsers fall back to checking every 30 s.

Alerts outside the app (`nms-notifier`):

1. **Telegram**: create a bot with @BotFather (`/newbot`), put its token in
   `TELEGRAM_BOT_TOKEN`, redeploy. Each person connects it under Network
   monitoring → Alerts → My alerts. To alert a group (e.g. the NOC group), add
   the bot to the group, make a code under *Who is told*, and send `/link <code>`
   in the group.
2. **E-mail**: set `SMTP_HOST`, `SMTP_PORT` (587 or 465), `SMTP_USER`,
   `SMTP_PASSWORD` and `SMTP_FROM`.
3. **WhatsApp**: needs a provider (see the SLA section) and an approved
   template for alerts in `NMS_WHATSAPP_CONTENT_SID` (Twilio) or
   `NMS_WHATSAPP_TEMPLATE_NAME` (Meta).
4. Set `APP_URL` to the address people open FiberOps at, so alerts link to the device.
5. An administrator adds routing rules under *Who is told*. Without a rule, nobody
   is alerted outside the app.

`docker compose logs --tail 50 nms-notifier` shows what was planned and sent.

Planned work: open **Maintenance** on the Network monitoring screen before
touching equipment, so its alarms are recorded but not announced.

Desktop alerts ("core-1 is down") are turned on per browser from the Network
monitoring screen. Browsers only allow them on https pages, so they work behind
the TLS proxy but not over plain http.

Tuning: `NMS_CYCLE_MS` (how often due devices are looked for, default 5 s),
`NMS_CONCURRENCY` (devices polled at once, default 16) and
`NMS_SAMPLE_RETENTION_HOURS` (every reading, default 48),
`NMS_HOURLY_RETENTION_DAYS` (hourly averages, default 90) and
`NMS_DAILY_RETENTION_DAYS` (daily averages, default 730). Days follow `P5_TIME_ZONE`. Each device has its
own check interval (default 60 s). A device is reported down after two missed
polls in a row, so about one to one and a half intervals after it stops answering.

Trying it without equipment: `npm run nms-simulator` starts four simulated
devices on `127.0.0.1` and writes `nms-simulator-devices.csv`; allow
`127.0.0.0/8`, import the file, and run `npm run nms-poller`. Development only.

## Team chat

Turn on with `CHAT_ENABLED=true` and redeploy (the migration is already applied).
The default channels appear the first time someone opens Team chat.

- Mentions and direct messages not seen within 2 minutes are sent by
  `nms-notifier`: by Telegram to people who connected it (Network monitoring →
  Alerts → My alerts), otherwise by e-mail, so set up the bot and/or SMTP as in
  Network monitoring. With neither, people only see mentions in the app.
- Set `APP_URL` so those messages link to the conversation.
- Live updates use the same server-sent-events stream as monitoring
  (`/api/live/stream`); see the proxy settings under Network monitoring.
- Administrators can delete any message; each removal is in Audit history.

## Staff KPIs

Turn on with `KPI_ENABLED=true` and redeploy. The migration runs as usual and adds an
index to the audit table, which takes a moment on a large table. Turn on incident SLA
targets (with working hours) so that "Fixed within SLA" is measured and times use
working hours. Targets and weights can be changed under Performance → Targets.
How it works: `docs/kpi.md`.

## Logs and troubleshooting

```sh
docker compose logs -f app
docker compose logs migrate          # why a release did not start
docker compose logs --tail 100 webhook-worker
docker compose logs --tail 100 nms-poller   # state changes: "core-1: UP -> DOWN"
```

- **`migrate` exited 1** — read its log. The previous containers keep
  running only if they were not yet replaced; run `--rollback` if the app is down.
- **Health check fails** — `/api/health` returns 503 when the app cannot reach
  the database. Check `docker compose ps database` and `DATABASE_URL`.
- **Sign-in does nothing** — the site is being served over plain HTTP; use the
  TLS proxy.
- **A device shows Degraded ("answers ping but not SNMP")** — wrong community
  or v3 credentials, SNMP disabled, or the device's SNMP access list does not
  include the server. **"Not polled: outside the allowed management networks"**
  — add its network under Allowed networks.

## Limits of this setup

- One server, one app container. Sign-in and upload rate limits are kept in
  memory per app process; several app instances would need a shared store.
- Workers poll the database; there is no external queue.
- Backups are full nightly dumps, so up to a day of changes can be lost.
  Point-in-time recovery (WAL archiving) is not set up.
