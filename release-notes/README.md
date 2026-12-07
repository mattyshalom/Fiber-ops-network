# Release notes

One file per version, `<version>.json`, written before the version is tagged. On-site servers
show these notes on their **Updates** screen and dashboard banner, so write them for the ISP's
administrators: what changed for them, in plain words, one line each.

```json
{
  "severity": "NORMAL",
  "minFrom": "1.0.0",
  "notes": [
    { "type": "feature", "text": "Engineers chosen by an administrator can add boxes and customers on the map." },
    { "type": "fix", "text": "Backups catch up after the server was switched off." }
  ]
}
```

- `type`: `feature`, `improvement`, `fix` or `security` (shown as "security fix").
- `severity`: `RECOMMENDED` marks the update as recommended; a `security` note does too.
- `minFrom` (optional): the oldest version that can update straight to this one. Leave it out
  unless an older version cannot take this one directly.

Check a file with `node scripts/release-publish.mjs --check <version>`. How to release:
`docs/p14-updates.md`, "Releasing a version".
