/**
 * The running FiberOps version (docs/p14-updates.md). Release images set FIBEROPS_VERSION at build
 * time (Dockerfile ARG); a source checkout (development, scripts/deploy.sh) falls back to
 * package.json's version. Safe in the browser only when passed down from the server.
 */
import packageJson from "@/package.json";

export function currentVersion(env: Record<string, string | undefined> = process.env): string {
  const v = env.FIBEROPS_VERSION?.trim();
  return v && parseVersion(v) ? v : packageJson.version;
}

/** "1.4.0" or "v1.4.0" → [1, 4, 0]; anything else (pre-release tags included) → null. */
export function parseVersion(value: string): [number, number, number] | null {
  const m = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/.exec(value.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when a is older than b, 0 when equal, positive when newer. Unparseable sorts oldest. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

export const isNewer = (candidate: string, than: string) => compareVersions(candidate, than) > 0;
