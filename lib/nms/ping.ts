import { execFile } from "node:child_process";
import { parseIpv4 } from "@/lib/nms/net";

/**
 * Reachability and round-trip time; with a burst of echoes also packet loss and jitter
 * (docs/p12-noc.md N1). `rttMs` is the average of the replies.
 */
export type PingResult = {
  ok: boolean;
  rttMs: number | null;
  /** Echoes sent and replies received (a burst; 1 and 0/1 for a single echo). */
  sent?: number;
  received?: number;
  /** Share of echoes without a reply, 0–100. */
  lossPct?: number;
  /** Average change in round-trip time between consecutive replies (needs two replies), ms. */
  jitterMs?: number | null;
};

const REPLY = /ttl[=:]\s*\d+/i;
const TIME = /time\s*([=<])\s*([\d.]+)\s*ms/i;
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Reads the system ping output: a reply line carries "ttl=" and usually "time=1.23 ms" or "time<1ms". */
export function parsePingOutput(output: string): PingResult {
  const replied = REPLY.test(output);
  if (!replied) return { ok: false, rttMs: null };
  const time = output.match(TIME);
  return { ok: true, rttMs: time ? (time[1] === "<" ? Number(time[2]) / 2 : Number(time[2])) : null };
}

/**
 * A burst of `sent` echoes: each reply line counts once (Windows "Destination host unreachable"
 * lines have no TTL, so they count as lost). Loss is measured, not guessed: replies are capped at
 * the number sent.
 */
export function parsePingBurst(output: string, sent: number): PingResult {
  const times: number[] = [];
  let received = 0;
  for (const line of output.split(/\r?\n/)) {
    if (!REPLY.test(line)) continue;
    received += 1;
    const t = line.match(TIME);
    if (t) times.push(t[1] === "<" ? Number(t[2]) / 2 : Number(t[2]));
  }
  received = Math.min(received, sent);
  const lossPct = sent > 0 ? round(((sent - received) / sent) * 100) : 100;
  const rttMs = times.length ? round(times.reduce((a, b) => a + b, 0) / times.length) : null;
  const jitterMs = times.length >= 2 ? round(times.slice(1).reduce((sum, t, i) => sum + Math.abs(t - times[i]), 0) / (times.length - 1)) : null;
  return { ok: received > 0, rttMs, sent, received, lossPct, jitterMs };
}

/** Echoes per poll (NMS_PING_COUNT, 1–10, default 4). */
export function pingCount() {
  const n = Number(process.env.NMS_PING_COUNT);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 4;
}

/**
 * ICMP echoes through the system ping command (no raw sockets needed in Node). The address is
 * validated first and passed as an argument, never through a shell. Windows ping exits 0 even for
 * "destination unreachable", so success is decided from the reply lines, not the exit code. Only
 * count and timeout options are used, which Windows, Linux and busybox ping all understand; echoes
 * are one second apart, so a burst of 4 takes about 3 seconds.
 */
export function ping(address: string, timeoutMs = 1500, count = pingCount()): Promise<PingResult> {
  if (parseIpv4(address) === null) return Promise.resolve({ ok: false, rttMs: null, sent: count, received: 0, lossPct: 100, jitterMs: null });
  const windows = process.platform === "win32";
  const args = windows
    ? ["-n", String(count), "-w", String(timeoutMs), address]
    : ["-c", String(count), "-W", String(Math.max(1, Math.ceil(timeoutMs / 1000))), address];
  return new Promise((resolve) => {
    execFile("ping", args, { timeout: timeoutMs * count + 3000, windowsHide: true }, (_error, stdout) => {
      resolve(parsePingBurst(String(stdout ?? ""), count));
    });
  });
}
