/**
 * One command for the whole app on this PC: the web app plus every background worker.
 *
 *   npm run dev:all     (next dev + workers)
 *   npm run start:all   (next start + workers, after npm run build)
 *
 * Feature switches come from .env (NMS_ENABLED, CHAT_ENABLED, KPI_ENABLED, BILLING_ENABLED, P5_*).
 * Each line of output is prefixed with the process name. Ctrl+C stops everything, including the
 * child node processes (on Windows a plain kill leaves them running). A worker that stops on its
 * own is restarted after 10 s; a second copy of a worker refuses to run (lib/worker-lease.ts), so
 * running this twice does not double-send.
 *
 * LIVE-NETWORK NOTE: billing-worker, nms-notifier, sla-notification-worker and webhook-worker send
 * messages to real staff/customers or act on IFB's routers (approved by the user 2026-12-06).
 * Leave one out with --skip=name,name (e.g. npm run dev:all -- --skip=nms-notifier).
 */
import { spawn, execSync } from "node:child_process";
import { existsSync } from "node:fs";

// Load .env for every child (some workers do not load it themselves). Values already set in the
// shell win over .env.
if (existsSync(".env")) process.loadEnvFile(".env");

const mode = process.argv.includes("--prod") ? "start" : "dev";
const skipArg = process.argv.find((a) => a.startsWith("--skip="));
const skip = new Set(skipArg ? skipArg.slice(7).split(",").map((s) => s.trim()).filter(Boolean) : []);

const PROCESSES = [
  { name: "app", script: mode, color: 36 },
  // Read-only monitoring and analysis.
  { name: "nms-poller", script: "nms-poller", color: 32 },
  { name: "nms-traps", script: "nms-traps", color: 32 },
  { name: "p5-nightly", script: "p5:nightly-worker", color: 35 },
  // These send messages or act on the live network.
  { name: "nms-notifier", script: "nms-notifier", color: 33 },
  { name: "sla-worker", script: "sla-notification-worker", color: 33 },
  { name: "webhooks", script: "webhook-worker", color: 33 },
  { name: "billing", script: "billing-worker", color: 31 },
].filter((p) => !skip.has(p.name) && !skip.has(p.script));

const width = Math.max(...PROCESSES.map((p) => p.name.length));
const children = new Map();
let stopping = false;

function log(p, line) {
  process.stdout.write(`\x1b[${p.color}m${p.name.padEnd(width)} |\x1b[0m ${line}\n`);
}

function start(p) {
  const child = spawn(`npm run ${p.script}`, { shell: true, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  children.set(p.name, child);
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) log(p, line);
    });
  }
  child.on("exit", (code) => {
    children.delete(p.name);
    if (stopping) return;
    log(p, `stopped (exit ${code}); restarting in 10 s`);
    setTimeout(() => { if (!stopping) start(p); }, 10_000);
  });
}

function killTree(child) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: "ignore" });
    else process.kill(-child.pid, "SIGTERM");
  } catch { /* already gone */ }
}

function stopAll() {
  if (stopping) return;
  stopping = true;
  console.log("\nStopping everything…");
  for (const child of children.values()) killTree(child);
  setTimeout(() => process.exit(0), 1500);
}

process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);

console.log(`Starting ${PROCESSES.map((p) => p.name).join(", ")}${skip.size ? ` (skipped: ${[...skip].join(", ")})` : ""}. Ctrl+C stops all.`);
for (const p of PROCESSES) start(p);
