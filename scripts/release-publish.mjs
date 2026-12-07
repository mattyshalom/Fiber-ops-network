#!/usr/bin/env node
/**
 * Add one version to the release list (docs/p14-updates.md, U3). The release workflow runs it;
 * it can also be run by hand to check a notes file.
 *
 *   node scripts/release-publish.mjs <releases.json> <version> <image@sha256:...> [notes file]
 *   node scripts/release-publish.mjs --check <version>     only check release-notes/<version>.json
 *
 * The notes file (default release-notes/<version>.json):
 *   { "severity": "NORMAL" | "RECOMMENDED", "minFrom": "1.2.0" (optional),
 *     "notes": [ { "type": "feature" | "improvement" | "fix" | "security", "text": "..." } ] }
 *
 * Refuses: a malformed version or image, a version already listed with a different image, an
 * empty or malformed notes file. Writes the list sorted newest first. Signing is done after this.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const IMAGE = /^[a-z0-9.-]+(:[0-9]{1,5})?(\/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$/;
const TYPES = ["feature", "improvement", "fix", "security"];
const fail = (m) => { console.error(`release-publish: ${m}`); process.exit(1); };
const cmp = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

function readNotes(version, file = `release-notes/${version}.json`) {
  if (!VERSION.test(version)) fail(`"${version}" is not a version like 1.4.0.`);
  if (!existsSync(file)) fail(`${file} is missing. Write the release notes before tagging.`);
  let n; try { n = JSON.parse(readFileSync(file, "utf8")); } catch (e) { fail(`${file} is not valid JSON: ${e.message}`); }
  const severity = n.severity ?? "NORMAL";
  if (!["NORMAL", "RECOMMENDED"].includes(severity)) fail(`${file}: severity must be NORMAL or RECOMMENDED.`);
  if (n.minFrom != null && (!VERSION.test(n.minFrom) || cmp(n.minFrom, version) >= 0)) fail(`${file}: minFrom must be an older version.`);
  if (!Array.isArray(n.notes) || !n.notes.length) fail(`${file}: notes must list at least one change.`);
  for (const x of n.notes) {
    if (!TYPES.includes(x?.type)) fail(`${file}: note type must be one of ${TYPES.join(", ")}.`);
    if (typeof x.text !== "string" || !x.text.trim() || x.text.length > 500) fail(`${file}: each note needs a text of up to 500 characters.`);
  }
  return { severity, minFrom: n.minFrom ?? null, notes: n.notes.map((x) => ({ type: x.type, text: x.text.trim() })) };
}

const args = process.argv.slice(2);
if (args[0] === "--check") {
  const n = readNotes(args[1]);
  console.log(`release-notes/${args[1]}.json is fine: ${n.notes.length} note(s), ${n.severity}.`);
} else {
  const [listFile, version, image, notesFile] = args;
  if (!listFile || !version || !image) fail("usage: release-publish.mjs <releases.json> <version> <image@sha256:...> [notes file]");
  if (!IMAGE.test(image)) fail(`"${image}" is not an image pinned by digest.`);
  const n = readNotes(version, notesFile);
  const list = JSON.parse(readFileSync(listFile, "utf8"));
  if (list.schema !== 1 || list.product !== "fiberops" || !Array.isArray(list.releases)) fail(`${listFile} is not a FiberOps release list.`);
  const old = list.releases.find((r) => r.version === version);
  if (old && old.image !== image) fail(`${version} is already published with another image. Use a new version number.`);
  const entry = { version, publishedAt: old?.publishedAt ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), severity: n.severity, notes: n.notes, image, ...(n.minFrom ? { minFrom: n.minFrom } : {}) };
  list.releases = [entry, ...list.releases.filter((r) => r.version !== version)].sort((a, b) => cmp(b.version, a.version));
  writeFileSync(listFile, `${JSON.stringify(list, null, 2)}\n`);
  console.log(`${version} added to ${listFile} (${list.releases.length} release(s) listed).`);
}
