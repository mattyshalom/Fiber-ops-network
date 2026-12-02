// MapLibre 6 runs its map work in a separate worker file that it looks for next to its own module.
// Once Next.js bundles MapLibre that file is not there ("Worker failed to load"), so it is served
// from public/maplibre/ instead (app/map-canvas.tsx and app/jobs-map.tsx call setWorkerUrl).
// Copied from the installed package on every install and build, so it always matches its version.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs");
const to = join(root, "public", "maplibre", "maplibre-gl-worker.mjs");
if (!existsSync(from)) {
  console.warn("[copy-map-worker] maplibre-gl is not installed; map worker not copied.");
} else {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}
