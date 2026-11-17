import { execFile } from "node:child_process";
import { parseIpv4 } from "@/lib/nms/net";

export type PingResult = { ok: boolean; rttMs: number | null };

/** Reads the system ping output: a reply line carries "ttl=" and usually "time=1.23 ms" or "time<1ms". */
export function parsePingOutput(output: string): PingResult {
  const replied = /ttl[=:]\s*\d+/i.test(output);
  if (!replied) return { ok: false, rttMs: null };
  const time = output.match(/time\s*([=<])\s*([\d.]+)\s*ms/i);
  return { ok: true, rttMs: time ? (time[1] === "<" ? Number(time[2]) / 2 : Number(time[2])) : null };
}

/**
 * One ICMP echo through the system ping command (no raw sockets needed in
 * Node). The address is validated first and passed as an argument, never
 * through a shell. Windows ping exits 0 even for "destination unreachable", so
 * success is decided from the reply line, not the exit code.
 */
export function ping(address: string, timeoutMs = 1500): Promise<PingResult> {
  if (parseIpv4(address) === null) return Promise.resolve({ ok: false, rttMs: null });
  const windows = process.platform === "win32";
  const args = windows
    ? ["-n", "1", "-w", String(timeoutMs), address]
    : ["-c", "1", "-W", String(Math.max(1, Math.ceil(timeoutMs / 1000))), address];
  return new Promise((resolve) => {
    execFile("ping", args, { timeout: timeoutMs + 2000, windowsHide: true }, (error, stdout) => {
      const result = parsePingOutput(String(stdout ?? ""));
      resolve(error && !result.ok ? { ok: false, rttMs: null } : result);
    });
  });
}
