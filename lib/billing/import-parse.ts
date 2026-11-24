/**
 * Reading existing subscribers (docs/p9-billing.md §19), pure and unit-tested:
 * MikroTik `/ppp secret export show-sensitive` output, or a CSV.
 */

export type ImportRow = {
  line: number; username: string; password: string; profile: string | null; service: string | null;
  staticIp: string | null; comment: string | null; disabled: boolean;
  accountRef: string | null; name: string | null; phone: string | null; email: string | null;
  plan: string | null; paidUntil: string | null; balanceNaira: number | null;
};

/** One RouterOS value: quoted ("…" with \" \\ and \XX UTF-8 byte escapes) or bare up to the next space. */
function readValue(s: string, i: number): [string, number] {
  if (s[i] !== '"') { let j = i; while (j < s.length && !/\s/.test(s[j])) j++; return [s.slice(i, j), j]; }
  const bytes: number[] = []; let j = i + 1;
  const push = (text: string) => { for (const b of Buffer.from(text, "utf8")) bytes.push(b); };
  while (j < s.length && s[j] !== '"') {
    if (s[j] === "\\" && j + 1 < s.length) {
      const hex = s.slice(j + 1, j + 3);
      if (/^[0-9A-F]{2}$/.test(hex)) { bytes.push(parseInt(hex, 16)); j += 3; continue; }
      push(s[j + 1]); j += 2; continue;
    }
    push(s[j++]);
  }
  return [Buffer.from(bytes).toString("utf8"), j + 1];
}

/** `key=value key2="v a l"` → map (keys lower-case). */
export function parseProps(s: string) {
  const props: Record<string, string> = {};
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    const eq = s.indexOf("=", i);
    if (eq < 0) break;
    const key = s.slice(i, eq).trim();
    if (!/^[a-z][a-z0-9-]*$/i.test(key)) { const sp = s.indexOf(" ", i); if (sp < 0) break; i = sp; continue; }
    const [value, next] = readValue(s, eq + 1);
    props[key.toLowerCase()] = value; i = next;
  }
  return props;
}

/** MikroTik export: only `add` lines under `/ppp secret`; wrapped lines (ending in \) are joined. */
export function parseRouterOsExport(text: string): ImportRow[] {
  const physical = text.replace(/\r\n/g, "\n").split("\n");
  const logical: Array<{ line: number; text: string }> = [];
  for (let i = 0; i < physical.length; i++) {
    let t = physical[i]; const start = i + 1;
    while (t.endsWith("\\") && i + 1 < physical.length) { t = t.slice(0, -1) + physical[++i].replace(/^\s+/, ""); }
    logical.push({ line: start, text: t.trim() });
  }
  const rows: ImportRow[] = [];
  let section = "";
  for (const { line, text: t } of logical) {
    if (!t || t.startsWith("#")) continue;
    if (t.startsWith("/")) { section = t.replace(/\s+/g, " ").toLowerCase(); continue; }
    if (section !== "/ppp secret" || !t.startsWith("add ")) continue;
    const p = parseProps(t.slice(4));
    rows.push({
      line, username: p.name ?? "", password: p.password ?? "", profile: p.profile ?? null, service: p.service ?? null,
      staticIp: p["remote-address"] ?? null, comment: p.comment ?? null, disabled: p.disabled === "yes",
      accountRef: null, name: null, phone: null, email: null, plan: null, paidUntil: null, balanceNaira: null,
    });
  }
  return rows;
}

/** Simple RFC 4180 CSV (quotes, doubled quotes, commas and newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let cell = ""; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; continue; }
    if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); out.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.some((x) => x.trim()));
}

const HEADERS: Record<string, keyof ImportRow> = {
  username: "username", user: "username", pppoe_username: "username", login: "username",
  password: "password", pppoe_password: "password",
  account: "accountRef", account_ref: "accountRef", account_number: "accountRef",
  name: "name", customer: "name", customer_name: "name", phone: "phone", email: "email",
  plan: "plan", profile: "profile", static_ip: "staticIp", ip: "staticIp", remote_address: "staticIp",
  paid_until: "paidUntil", expiry: "paidUntil", expires: "paidUntil", balance: "balanceNaira", comment: "comment", status: "disabled",
};

export function parseImportCsv(text: string): { rows: ImportRow[]; unknownColumns: string[] } {
  const [head, ...body] = parseCsv(text.replace(/^﻿/, ""));
  if (!head) return { rows: [], unknownColumns: [] };
  const keys = head.map((h) => HEADERS[h.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? null);
  const rows = body.map((cells, i) => {
    const r: ImportRow = { line: i + 2, username: "", password: "", profile: null, service: "pppoe", staticIp: null, comment: null, disabled: false, accountRef: null, name: null, phone: null, email: null, plan: null, paidUntil: null, balanceNaira: null };
    keys.forEach((k, j) => {
      const v = (cells[j] ?? "").trim();
      if (!k || !v) return;
      if (k === "disabled") r.disabled = /^(disabled|suspended|inactive|no|false|0)$/i.test(v);
      else if (k === "balanceNaira") { const n = Number(v.replace(/[₦,\s]/g, "")); r.balanceNaira = Number.isFinite(n) ? n : null; }
      else (r as Record<string, unknown>)[k] = v;
    });
    return r;
  });
  return { rows, unknownColumns: head.filter((_, i) => !keys[i]) };
}

/** Plan name / profile → comparable key ("Net-Starter", "net starter", "NET_STARTER" → "netstarter"). */
export const planKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
