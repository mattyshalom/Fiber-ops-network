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
| U3: release pipeline | `.github/workflows/release.yml`, `scripts/release-publish.mjs`, `release-notes/`, public list in `mattyshalom/fiberops-releases` | built |
| U4: install bundle for sites without the source | `scripts/install.sh`, `scripts/make-bundle.sh` (files carried in the image at `/opt/fiberops-bundle`), bundle handling in `scripts/updater.sh` | built |

## Sites without the source (U4)

Every release image carries the files a server needs besides the image: the compose file (without
`build: .`), `.env.example`, the updater and backup scripts, the RADIUS and Grafana configuration,
the setup guide and the public key. `scripts/make-bundle.sh` collects them during the image build
into `/opt/fiberops-bundle`. So the files always match the version, are private like the image,
and are covered by the signed digest.

- **First install:** `scripts/install.sh`, the one file a customer gets (with its download key). It
  carries ThinkNet's public key inside (the bundle build checks it matches), checks the release
  list, pulls the newest version by digest, copies the bundle out of the image, writes `.env` with
  fresh secrets and `BOOTSTRAP_SERVER_OWNER="true"` (the first organization owns the server, so its
  admins see Updates; it never makes anyone a platform operator), starts the stack, waits until
  healthy, removes the first password from `.env` and installs the updater.
- **Updates:** a folder with `.fiberops-bundle` is a bundle site. Before stopping anything the
  updater takes the new version's files out of its image and checks the compose file against
  this server's `.env` (`docker compose config`); it keeps the current files. After the backup it
  puts the new files in place (each by rename, so the running updater keeps its copy), then starts
  every regular service of the new version plus those running before. On rollback the old files
  go back and services only the new version has are removed (`--remove-orphans`). If the update
  brought a new `updater.sh`, the service exits afterwards and systemd starts the new one.
- `.env`, `backups/` and `.deploy/` are never part of the bundle and are never replaced.
- Images before 1.0.3 have no bundle; `install.sh` refuses them.

## How the app and the updater talk

Only through the database; the app never runs Docker or touches the server.

- The updater writes `NmsWorkerState` keys `updater.seenAt` (heartbeat, every 30 s),
  `updater.checkedAt`, `updater.checkError`. The app reads `updater.checkRequested` (set by
  **Check now**).
- The updater writes releases into `AppRelease` (only from a list whose signature checked out).
- The app creates an `AppUpdate` (SCHEDULED). A unique partial index allows only one SCHEDULED
  or RUNNING update. The updater claims it (`RUNNING`), writes `step` and appends to `log`, and
  ends it `DONE`, `FAILED` or `ROLLED_BACK`.

## Releasing a version

1. Set `"version"` in `package.json` (for example `1.2.0`) and write `release-notes/1.2.0.json`
   (format in `release-notes/README.md`). Check it: `node scripts/release-publish.mjs --check 1.2.0`.
2. Commit, then `git tag v1.2.0 && git push origin main v1.2.0`.
3. The **Release** workflow (GitHub → Actions) checks the tag matches `package.json`, builds the
   image with `FIBEROPS_VERSION`, pushes `ghcr.io/mattyshalom/fiberops:1.2.0` (private), adds the
   version with its digest to `releases.json` in `mattyshalom/fiberops-releases`, signs it,
   checks the signature against the committed public key, and pushes.
4. Servers with the updater see it within a day, or at once with **Check now**. Nothing is
   installed until a site's administrator chooses to.

A published version cannot be given another image: use a new version number. Re-running the
workflow for the same build changes nothing.

### Keys

- **Signing key** (Ed25519): GitHub secret `RELEASE_SIGNING_KEY` in the app repository; public
  half in `scripts/release-signing.pub.pem`. The private key exists only in that secret and
  in ThinkNet's offline copy (USB). If it leaks, make a new pair, update the secret and ship the
  new public key in a release signed with the old one; then old servers move over with it.
- **Release-list deploy key** (SSH): write access to `fiberops-releases` only; GitHub secret
  `RELEASES_DEPLOY_KEY`.
- **Site download keys** (U4): each on-site server needs a token that can pull the private
  image. GitHub has no per-package pull-only token, so plan a separate machine account with
  `read:packages`, or a registry with per-site tokens; decided with the install bundle.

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
- End to end on throwaway installs (local registry, test-signed list), 2026-12-07: source site
  1.0.0 → 1.0.1 and → 1.0.3 DONE, broken 1.0.2 ROLLED_BACK with its migration undone; bundle site
  installed unattended by `install.sh` (1.0.3; organization owns the server, first password removed
  from `.env`), 1.0.3 → 1.0.4 DONE with a new compose service and a new updater (restart flagged),
  broken 1.0.5 ROLLED_BACK with the 1.0.4 files restored byte for byte and the extra service
  removed. First real update: IFB's laptop 1.0.1 → 1.0.2 from the Updates screen.
- Not tested on a real server: `sudo scripts/updater.sh install` from `install.sh` (tested
  separately on the laptop) and `install.sh` itself on Ubuntu.
