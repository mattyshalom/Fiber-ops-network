# P14: One-click updates for on-site installs

Organizations that run FiberOps on their own server see new versions in the app, with a list of
new features and fixes, and install one with a single click. Updates are never forced, and
ThinkNet cannot push one to a site.

## Decisions

- **Releases on GitHub.** A tag `vX.Y.Z` builds the image, pushes it to a private registry
  (ghcr.io) and publishes a signed release list to a public repository (notes only, no code).
- **Signed list.** The list is signed with ThinkNet's Ed25519 key. Each server holds the public
  key (`scripts/release-signing.pub.pem`) and refuses an unsigned or altered list. Images are
  named by digest (`@sha256:`) in the signed list, so the download is the exact image built.
- **Download key per site.** Each site gets a pull-only registry token, so a key can be revoked
  for one site without affecting the others.
- **Who:** administrators (ORG_ADMIN, PLATFORM_ADMIN) of the organization that owns the server
  (`Organization.isPlatform`). On a hosted server, tenant organizations never see updates.
- **When:** now, or tonight at 01:00 in `P5_TIME_ZONE`. A scheduled update can be cancelled
  until it starts.

## Pieces

| Piece | Where | Status |
|---|---|---|
| U1: Updates screen, banner, requests | `lib/updates.ts`, `app/api/updates/*`, `app/updates-workspace.tsx`, models `AppRelease`, `AppUpdate` | built |
| U2: the updater on the server | `scripts/updater.sh` (systemd `fiberops-updater`) | built |
| U3: release pipeline | GitHub Actions on tag, signing key, public release repository | next |
| U4: install bundle for sites without the source | compose file, scripts, key | later |

## How the app and the updater talk

Only through the database; the app never runs Docker or touches the server.

- The updater writes `NmsWorkerState` keys `updater.seenAt` (heartbeat, every 30 s),
  `updater.checkedAt`, `updater.checkError`. The app reads `updater.checkRequested` (set by
  **Check now**).
- The updater writes releases into `AppRelease` (only from a list whose signature checked out).
- The app creates an `AppUpdate` (SCHEDULED). A unique partial index allows only one SCHEDULED
  or RUNNING update. The updater claims it (`RUNNING`), writes `step` and appends to `log`, and
  ends it `DONE`, `FAILED` or `ROLLED_BACK`.

## Release list

`releases.json`, with the signature, base64, in `releases.json.sig`:

```json
{ "schema": 1, "product": "fiberops", "releases": [
  { "version": "1.5.0", "publishedAt": "2026-12-20T10:00:00Z", "severity": "NORMAL",
    "notes": [{ "type": "feature", "text": "..." }, { "type": "fix", "text": "..." }],
    "image": "ghcr.io/<owner>/fiberops@sha256:<64 hex>", "minFrom": "1.3.0" } ] }
```

Note types: `feature`, `improvement`, `fix`, `security`. `severity: "RECOMMENDED"` or any
`security` note marks the release as recommended. `minFrom`: the oldest version that may update
straight to it; older ones are offered the newest release they can take first.

## An update, step by step (scripts/updater.sh)

1. Download the list again and check its signature; take the image for the version from the
   signed list (never from the database).
2. Log in with the site's download key and pull the image. If that fails: FAILED, nothing changed.
3. Note the running app services (billing ones included) and the version they run.
4. Stop them (the database, backups and RADIUS keep running) and back up the database
   (`BACKUP_DIR/pre-update-<from>-to-<to>-<time>.dump`), checking the backup can be read.
   If the backup fails: start the services again, FAILED, nothing changed.
5. Start the new version: migrations run first (`migrate` must finish), then the app and workers.
   Wait up to 4 minutes for `/api/health`.
6. Success: `.deploy/current` and `.deploy/previous` are updated, DONE.
7. Failure: stop, restore the backup, start the previous version, ROLLED_BACK. The restored
   database still holds the update as RUNNING, so the outcome is written after the restore. If
   that fails too: `.deploy/ROLLBACK-FAILED` says what to do by hand.

An update left RUNNING when the updater restarts (for example a power cut) is marked FAILED with
a note to check the version, rather than left spinning.

**(live network)** Steps 4 to 6 stop monitoring, alerts and the billing worker for 1 to 3
minutes. RADIUS is not restarted. That is why **Tonight** exists.

## Tested

- Signature check (good list, altered list, other key, missing signature), storing the list
  (malformed versions and non-digest images skipped, quotes and SQL in fields harmless), claiming
  an update (not before its time, only once), progress and outcome writes: in a Linux container
  against the test database.
- Not yet run end to end: pull, stop, backup, start, rollback. That needs a real release (U3)
  and is to be tried on a test install before any customer site.
