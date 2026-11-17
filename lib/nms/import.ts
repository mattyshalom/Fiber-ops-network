import { createDeviceSchema } from "@/lib/nms/schemas";
import { parseCsv } from "@/lib/staged-import";

/**
 * Device list import (CSV). Columns, case-insensitive; only name, kind and ip are required:
 *
 *   name, kind (router/switch/olt/other), ip, ping (yes/no, default yes),
 *   snmp (v2c / v3 / none, default none), community, snmp_port (default 161),
 *   v3_user, v3_level (noAuthNoPriv/authNoPriv/authPriv), v3_auth_protocol, v3_auth_key,
 *   v3_priv_protocol, v3_priv_key, vendor, model, site (asset code), parent (device name),
 *   poll_seconds (default 60)
 */
export const IMPORT_COLUMNS = [
  "name", "kind", "ip", "ping", "snmp", "community", "snmp_port", "v3_user", "v3_level", "v3_auth_protocol",
  "v3_auth_key", "v3_priv_protocol", "v3_priv_key", "vendor", "model", "site", "parent", "poll_seconds",
] as const;

export const MAX_IMPORT_ROWS = 2000;

export type ImportIssue = { row: number; message: string };
export type ImportedDevice = ReturnType<typeof createDeviceSchema.parse> & { row: number; siteCode: string | null; parentName: string | null };

const yes = (value: string | undefined, fallback: boolean) => {
  const text = (value ?? "").trim().toLowerCase();
  if (!text) return fallback;
  if (["yes", "y", "true", "1", "on"].includes(text)) return true;
  if (["no", "n", "false", "0", "off"].includes(text)) return false;
  return null;
};

/** Parses and validates every row. Row numbers count the header as row 1, as a spreadsheet does. */
export function parseDeviceCsv(text: string): { devices: ImportedDevice[]; issues: ImportIssue[] } {
  const parsed = parseCsv(text.replace(/^﻿/, ""));
  if (parsed.error) return { devices: [], issues: [{ row: 1, message: parsed.error }] };
  const lower = (record: Record<string, string>) => Object.fromEntries(Object.entries(record).map(([key, value]) => [key.trim().toLowerCase(), value.trim()]));
  const headers = parsed.headers.map((header) => header.trim().toLowerCase());
  const unknown = headers.filter((header) => header && !(IMPORT_COLUMNS as readonly string[]).includes(header));
  if (unknown.length) return { devices: [], issues: [{ row: 1, message: `Unknown column(s): ${unknown.join(", ")}. Allowed: ${IMPORT_COLUMNS.join(", ")}.` }] };
  for (const required of ["name", "kind", "ip"]) {
    if (!headers.includes(required)) return { devices: [], issues: [{ row: 1, message: `The "${required}" column is required.` }] };
  }
  if (parsed.records.length > MAX_IMPORT_ROWS) return { devices: [], issues: [{ row: 1, message: `Import at most ${MAX_IMPORT_ROWS} devices at a time.` }] };

  const devices: ImportedDevice[] = [];
  const issues: ImportIssue[] = [];
  const names = new Map<string, number>();
  const addresses = new Map<string, number>();
  parsed.records.forEach((raw, index) => {
    const row = index + 2;
    const r = lower(raw);
    const ping = yes(r.ping, true);
    if (ping === null) return issues.push({ row, message: `ping must be yes or no, not "${r.ping}".` });
    const version = (r.snmp || "none").toLowerCase();
    let snmp: unknown = null;
    if (version === "v2c" || version === "2c") snmp = { version: "V2C", community: r.community ?? "" };
    else if (version === "v3" || version === "3") {
      snmp = {
        version: "V3", username: r.v3_user ?? "", securityLevel: r.v3_level || "authPriv",
        ...(r.v3_auth_protocol ? { authProtocol: r.v3_auth_protocol.toLowerCase() } : {}),
        ...(r.v3_auth_key ? { authKey: r.v3_auth_key } : {}),
        ...(r.v3_priv_protocol ? { privProtocol: r.v3_priv_protocol.toLowerCase() } : {}),
        ...(r.v3_priv_key ? { privKey: r.v3_priv_key } : {}),
      };
    } else if (version !== "none" && version !== "no") return issues.push({ row, message: `snmp must be v2c, v3 or none, not "${r.snmp}".` });
    const number = (value: string | undefined, fallback: number) => (value ? Number(value) : fallback);
    const result = createDeviceSchema.safeParse({
      name: r.name ?? "", kind: (r.kind ?? "").toUpperCase(), managementIp: r.ip ?? "", pingEnabled: ping, snmp,
      snmpPort: number(r.snmp_port, 161), pollIntervalSec: number(r.poll_seconds, 60),
      vendor: r.vendor || null, model: r.model || null,
    });
    if (!result.success) {
      const issue = result.error.issues[0];
      const field = issue?.path.join(".");
      const message = issue?.path[0] === "kind" ? `kind must be router, switch, olt or other, not "${r.kind}".` : `${field ? `${field}: ` : ""}${issue?.message ?? "Invalid row."}`;
      return issues.push({ row, message });
    }
    const nameKey = result.data.name.toLowerCase();
    if (names.has(nameKey)) return issues.push({ row, message: `The name "${result.data.name}" is also used on row ${names.get(nameKey)}.` });
    names.set(nameKey, row);
    const addressKey = `${result.data.managementIp}:${result.data.snmpPort}`;
    if (addresses.has(addressKey)) return issues.push({ row, message: `${addressKey} is also used on row ${addresses.get(addressKey)}.` });
    addresses.set(addressKey, row);
    devices.push({ ...result.data, row, siteCode: r.site || null, parentName: r.parent || null });
  });
  return { devices, issues };
}

export function importTemplate() {
  return [
    IMPORT_COLUMNS.join(","),
    "core-rtr-1,router,10.20.0.1,yes,v2c,replace-me,161,,,,,,,MikroTik,CCR2004,POP-01,,60",
    "agg-sw-1,switch,10.20.0.11,yes,v3,,161,nms-ro,authPriv,sha256,replace-me-auth,aes,replace-me-priv,Huawei,S5735,POP-01,core-rtr-1,60",
    "olt-1,olt,10.20.1.21,yes,v2c,replace-me,161,,,,,,,Huawei,MA5800-X7,POP-01,agg-sw-1,60",
  ].join("\n") + "\n";
}
