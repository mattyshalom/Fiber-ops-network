import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isMikrotik } from "@/lib/nms/mikrotik";
import { isVsolOlt } from "@/lib/nms/olt-vsol";
import { prisma } from "@/lib/prisma";
import { readCliLogin } from "@/lib/provisioning/service";
import { openCli, type Cli, type CliLogin } from "@/lib/provisioning/telnet";
import { CLI_ERROR } from "@/lib/provisioning/templates";
import { decryptSecret, encryptSecret } from "@/lib/webhooks/crypto";
import { diff, normalize, sha256 } from "@/lib/config-backup/text";

/**
 * Configuration backup (docs/p13-operations-platform-plan.md T7). READS ONLY:
 *   MikroTik  RouterOS v7 REST API: POST /rest/execute { script: "/export", as-string } — the
 *             export RouterOS prints, passwords hidden as RouterOS hides them by default.
 *   VSOL OLT  Telnet: show running-config (the T5 client; paging answered).
 * Each device is read once a night (01:00–05:00, P5_TIME_ZONE) when an administrator has turned
 * backup on for it, and on "Back up now". A new version is kept only when the configuration
 * changed; then a warning alarm "configuration changed" opens until someone reviews it.
 */

export type BackupMethod = "MIKROTIK_EXPORT" | "VSOL_RUNNING_CONFIG";
type Device = { id: string; organizationId: string; name: string; kind: string; vendor: string | null; sysObjectId: string | null; managementIp: string; cliProtocol: string | null; cliPort: number | null; cliCredentials: string | null };

export function backupMethod(d: Pick<Device, "kind" | "vendor" | "sysObjectId">): BackupMethod | null {
  if (isVsolOlt(d)) return "VSOL_RUNNING_CONFIG";
  if (isMikrotik(d.sysObjectId) || /mikrotik|routeros/i.test(d.vendor ?? "")) return "MIKROTIK_EXPORT";
  return null;
}
export const METHOD_LABEL: Record<BackupMethod, string> = { MIKROTIK_EXPORT: "RouterOS export (REST API)", VSOL_RUNNING_CONFIG: "show running-config (Telnet)" };
/** Which login each method needs. */
export const METHOD_PROTOCOL: Record<BackupMethod, string> = { MIKROTIK_EXPORT: "REST", VSOL_RUNNING_CONFIG: "TELNET" };

export type Fetchers = {
  rest?: (api: { url: string; user: string; password: string; insecureTls: boolean }, script: string) => Promise<string>;
  cli?: (login: CliLogin) => Promise<Pick<Cli, "run" | "close">>;
};

/** RouterOS REST /execute with as-string: runs the script and returns what it printed. */
export function restExecute(api: { url: string; user: string; password: string; insecureTls: boolean }, script: string, timeoutMs = 60_000): Promise<string> {
  const url = new URL("/rest/execute", api.url);
  const payload = JSON.stringify({ script, "as-string": "" });
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = send(url, {
      method: "POST", timeout: timeoutMs,
      headers: { Authorization: `Basic ${Buffer.from(`${api.user}:${api.password}`).toString("base64")}`, "Content-Type": "application/json", Accept: "application/json", "Content-Length": Buffer.byteLength(payload) },
      ...(url.protocol === "https:" ? { rejectUnauthorized: !api.insecureTls } : {}),
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let body: unknown = raw;
        try { body = JSON.parse(raw); } catch { /* text */ }
        if (res.statusCode === 401) return reject(new Error("The router refused the user name or password."));
        if (res.statusCode !== 200) return reject(new Error(`The router answered ${res.statusCode}${typeof body === "object" && body && "detail" in body ? ` (${String((body as { detail: unknown }).detail).slice(0, 160)})` : ""}.`));
        const ret = typeof body === "object" && body && "ret" in body ? (body as { ret: unknown }).ret : null;
        if (typeof ret !== "string") return reject(new Error("The router did not return the export (RouterOS 7 with the REST API is needed)."));
        resolve(ret);
      });
    });
    req.on("timeout", () => req.destroy(new Error(`No answer from ${url.host} within ${timeoutMs / 1000} s.`)));
    req.on("error", reject);
    req.write(payload); req.end();
  });
}

/** Read the configuration from the device. Throws with a message for people. */
export async function fetchConfig(d: Device, fetchers: Fetchers = {}): Promise<{ method: BackupMethod; text: string }> {
  const method = backupMethod(d);
  if (!method) throw new Error("Backup is available for MikroTik routers and VSOL OLTs.");
  if (!d.cliCredentials || d.cliProtocol !== METHOD_PROTOCOL[method]) throw new Error(`Save a ${METHOD_PROTOCOL[method] === "REST" ? "REST API" : "Telnet"} login for this device first.`);
  const login = readCliLogin(d.cliCredentials) as { username: string; password: string; enablePassword?: string | null; insecureTls?: boolean };
  if (method === "MIKROTIK_EXPORT") {
    const port = d.cliPort ?? 443;
    const url = `${port === 80 ? "http" : "https"}://${d.managementIp}${port === 80 || port === 443 ? "" : `:${port}`}`;
    const text = await (fetchers.rest ?? restExecute)({ url, user: login.username, password: login.password, insecureTls: login.insecureTls ?? true }, "/export");
    if (!/\/(interface|ip|system)\b/.test(text)) throw new Error("The router's answer does not look like a configuration export.");
    return { method, text };
  }
  const cli = await (fetchers.cli ?? openCli)({ host: d.managementIp, port: d.cliPort ?? 23, username: login.username, password: login.password, enablePassword: login.enablePassword, timeoutMs: 60_000 });
  try {
    const text = await cli.run("show running-config");
    if (CLI_ERROR.test(text.split("\n").slice(0, 3).join("\n"))) throw new Error(`The OLT refused show running-config: ${text.slice(0, 160)}`);
    if (text.split("\n").length < 5) throw new Error("The OLT's answer is too short to be its configuration.");
    return { method, text };
  } finally { cli.close(); }
}

const ALARM = "CONFIG_CHANGED";

/** Read one device now and keep a version if it changed. */
export async function backupDevice(deviceId: string, trigger: "SCHEDULE" | "MANUAL", fetchers: Fetchers = {}, now = new Date()) {
  const d = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: deviceId }, select: { id: true, organizationId: true, name: true, kind: true, vendor: true, sysObjectId: true, managementIp: true, cliProtocol: true, cliPort: true, cliCredentials: true } });
  let read: { method: BackupMethod; text: string };
  try { read = await fetchConfig(d, fetchers); } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    await prisma.nmsDevice.update({ where: { id: d.id }, data: { configBackupAt: now, configBackupError: message } });
    return { device: d.name, result: "FAILED" as const, error: message };
  }
  const text = normalize(read.text);
  const hash = sha256(text);
  const last = await prisma.deviceConfigBackup.findFirst({ where: { deviceId: d.id }, orderBy: { takenAt: "desc" } });
  if (last?.sha256 === hash) {
    await prisma.$transaction([
      prisma.deviceConfigBackup.update({ where: { id: last.id }, data: { lastSeenAt: now } }),
      prisma.nmsDevice.update({ where: { id: d.id }, data: { configBackupAt: now, configBackupError: null } }),
    ]);
    return { device: d.name, result: "UNCHANGED" as const, error: null };
  }
  const change = last ? diff(normalize(decryptSecret(last.content)), text, 0) : null;
  await prisma.$transaction(async (tx) => {
    const row = await tx.deviceConfigBackup.create({ data: {
      organizationId: d.organizationId, deviceId: d.id, method: read.method, trigger, takenAt: now, lastSeenAt: now, sha256: hash,
      lines: text ? text.split("\n").length : 0, bytes: Buffer.byteLength(text), added: change?.added ?? null, removed: change?.removed ?? null, content: encryptSecret(text),
      // The first version is not a change anyone needs to review.
      ...(last ? {} : { reviewedAt: now }),
    } });
    await tx.nmsDevice.update({ where: { id: d.id }, data: { configBackupAt: now, configBackupError: null } });
    if (change && (change.added || change.removed)) {
      const title = `${d.name}: configuration changed (+${change.added} −${change.removed})`;
      const open = await tx.nmsAlarm.findFirst({ where: { deviceId: d.id, type: ALARM, state: { not: "CLEARED" } } });
      if (open) await tx.nmsAlarm.update({ where: { id: open.id }, data: { title, lastSeenAt: now, detail: `Latest version ${row.id}` } });
      else {
        const alarm = await tx.nmsAlarm.create({ data: { organizationId: d.organizationId, deviceId: d.id, type: ALARM, severity: "WARNING", title, detail: `Latest version ${row.id}`, openedAt: now, lastSeenAt: now } });
        await tx.nmsAlarmEvent.create({ data: { organizationId: d.organizationId, alarmId: alarm.id, kind: "OPENED", at: now } });
      }
    }
  });
  return { device: d.name, result: last ? "CHANGED" as const : "FIRST" as const, error: null };
}

/** A person looked at the change(s): mark them reviewed and clear the alarm. */
export async function reviewChanges(organizationId: string, deviceId: string, userId: string, now = new Date()) {
  await prisma.$transaction(async (tx) => {
    await tx.deviceConfigBackup.updateMany({ where: { organizationId, deviceId, reviewedAt: null }, data: { reviewedAt: now, reviewedById: userId } });
    const open = await tx.nmsAlarm.findFirst({ where: { organizationId, deviceId, type: ALARM, state: { not: "CLEARED" } } });
    if (open) {
      await tx.nmsAlarm.update({ where: { id: open.id }, data: { state: "CLEARED", clearedAt: now } });
      await tx.nmsAlarmEvent.create({ data: { organizationId, alarmId: open.id, kind: "CLEARED", at: now, note: "Configuration change reviewed." } });
    }
  });
}

/** "Back up now": due at once. */
export async function backupNow(deviceId: string) {
  const key = `config.backup.${deviceId}`;
  await prisma.nmsWorkerState.upsert({ where: { key }, create: { key, value: "2000-01-01T00:00:00.000Z" }, update: { value: "2000-01-01T00:00:00.000Z" } });
}

const hourIn = (now: Date, timeZone: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now));

/**
 * One pass (poller, every minute): devices with backup on, up, and a login, that are due — asked
 * for now, or between 01:00 and 05:00 local time and not read in the last 6 hours (a backup taken
 * by hand during the day does not cancel the night's; one read per night, the window being 4 hours). Claimed first,
 * so two pollers never read the same device. Versions older than a year are removed (the newest 10
 * of each device are always kept).
 */
export async function runConfigBackups(now = new Date(), fetchers: Fetchers = {}, timeZone = process.env.P5_TIME_ZONE?.trim() || "Africa/Lagos") {
  const devices = await prisma.nmsDevice.findMany({ where: { configBackup: true, enabled: true, state: { in: ["UP", "DEGRADED"] }, cliCredentials: { not: null } }, select: { id: true } });
  const night = hourIn(now, timeZone) >= 1 && hourIn(now, timeZone) < 5;
  const results = [];
  for (const d of devices) {
    const key = `config.backup.${d.id}`;
    const due = new Date(now.getTime() - 6 * 3_600_000).toISOString();
    const asked = await prisma.nmsWorkerState.updateMany({ where: { key, value: { startsWith: "2000-" } }, data: { value: now.toISOString() } });
    let trigger: "MANUAL" | "SCHEDULE" | null = asked.count ? "MANUAL" : null;
    if (!trigger && night) {
      const n = await prisma.$executeRaw`INSERT INTO "NmsWorkerState" (key, value, "updatedAt") VALUES (${key}, ${now.toISOString()}, now())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now() WHERE "NmsWorkerState".value < ${due}`;
      if (n > 0) trigger = "SCHEDULE";
    }
    if (trigger) results.push(await backupDevice(d.id, trigger, fetchers, now));
  }
  if (results.length) {
    const yearAgo = new Date(now.getTime() - 365 * 86_400_000);
    await prisma.$executeRaw`DELETE FROM "DeviceConfigBackup" b WHERE b."takenAt" < ${yearAgo}
      AND b.id NOT IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY "deviceId" ORDER BY "takenAt" DESC) AS n FROM "DeviceConfigBackup") r WHERE r.n <= 10)`;
  }
  return results;
}
