// Copyright (c) 2026 ThinkNet. All rights reserved. Proprietary and confidential; see LICENSE.
/**
 * Compile the background workers and admin commands (every `tsx scripts/…` / `tsx prisma/…` npm
 * script) into minified JavaScript under dist/, so the production image carries no TypeScript
 * source (Dockerfile). Packages stay external: they come from node_modules in the image.
 *
 *   node scripts/build-workers.mjs                      build dist/
 *   node scripts/build-workers.mjs --rewrite-package-json
 *       also point those npm scripts at the compiled files (only inside the Docker build), so
 *       `npm run nms-poller` and the other documented commands keep working in the image.
 */
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";

const SKIP = /^(snmp-walk|nms-simulator|perf:|db:import-legacy)/; // laptop tools and load tests: not shipped
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const TSX = /^tsx (?:--env-file=\S+ )?((?:scripts|prisma)\/[\w./-]+)\.ts$/;
const entries = Object.entries(pkg.scripts).flatMap(([name, cmd]) => {
  const m = TSX.exec(cmd);
  return m && !SKIP.test(name) ? [{ name, source: `${m[1]}.ts`, out: `dist/${m[1]}.cjs` }] : [];
});

const banner = "/* Copyright (c) 2026 ThinkNet. All rights reserved. Proprietary and confidential. */";
for (const e of entries) {
  await build({
    entryPoints: [e.source], outfile: e.out, bundle: true, platform: "node", target: "node22", format: "cjs",
    packages: "external", minify: true, legalComments: "none", sourcemap: false, banner: { js: banner }, logLevel: "warning",
  });
}
console.log(`[build-workers] ${entries.length} compiled: ${entries.map((e) => e.name).join(", ")}`);

if (process.argv.includes("--rewrite-package-json")) {
  for (const e of entries) pkg.scripts[e.name] = `node ${e.out}`;
  pkg.scripts.start = "node server.js"; // the image runs the standalone server
  writeFileSync("package.json", `${JSON.stringify(pkg, null, 2)}\n`);
  console.log("[build-workers] package.json scripts now run the compiled files.");
}
