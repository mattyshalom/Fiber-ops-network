import { parseCsv } from "@/lib/billing/import-parse";
import { normalizeSerial } from "@/lib/nms/olt-huawei";

/**
 * Bulk matching of ONTs to customers (docs/p7-nms.md §29). Pure helpers:
 *  - suggestions from an ONT's description: the customer's name (all of a short
 *    name, or most of a long one), phone number or account/PPPoE name appearing in it;
 *  - reading an imported list of serial + account number (or PPPoE user name).
 */

export type CustomerForMatch = { id: string; accountRef: string; name: string; phone: string | null; usernames: string[] };
export type Suggestion = { customerId: string; accountRef: string; name: string; score: number; reason: string };

const STOP = new Set(["the", "and", "mr", "mrs", "miss", "dr", "chief", "engr", "alhaji", "pastor", "house", "road", "street", "close", "estate", "phase", "block", "flat", "fat", "port", "client", "customer", "home", "office", "ltd", "limited", "nig", "nigeria", "lagos", "ikorodu"]);
export const words = (text: string | null) => (text ?? "").toLowerCase().split(/[^a-z0-9@._-]+|[._-]+(?=[a-z])/).map((w) => w.replace(/^[._-]+|[._-]+$/g, "")).filter(Boolean);
const nameWords = (name: string) => words(name).filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
const digits = (s: string | null) => (s ?? "").replace(/\D/g, "");

/** "IFB231", "IFB-232", "TN 00012" → "ifb231", "ifb232", "tn00012" (letters then digits, at least 5 characters). */
export function accountNumber(text: string | null): string | null {
  const m = (text ?? "").toLowerCase().match(/(?:^|[^a-z])([a-z]{2,5})[- ]?(\d{2,6})(?!\d)/);
  return m && m[1].length + m[2].length >= 5 ? m[1] + m[2] : null;
}

/** `ref` inside `text`, but a number never matches the start of a longer one (IFB23 is not IFB231). */
const containsRef = (text: string, ref: string) => {
  for (let i = text.indexOf(ref); i >= 0; i = text.indexOf(ref, i + 1)) if (!(/\d$/.test(ref) && /\d/.test(text[i + ref.length] ?? ""))) return true;
  return false;
};

/** An index of customers by the words of their names, phone tails and account / PPPoE names. */
export function buildIndex(customers: CustomerForMatch[]) {
  const byWord = new Map<string, Set<string>>();
  const byPhone = new Map<string, Set<string>>();
  const byRef = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, id: string) => { const s = m.get(k) ?? new Set(); s.add(id); m.set(k, s); };
  for (const c of customers) {
    for (const w of new Set(nameWords(c.name))) add(byWord, w, c.id);
    const p = digits(c.phone); if (p.length >= 10) add(byPhone, p.slice(-10), c.id);
    for (const r of [c.accountRef, ...c.usernames]) { const k = r.toLowerCase().replace(/[^a-z0-9]/g, ""); if (k.length >= 4) add(byRef, k, c.id); }
    // The account number on its own (e.g. IFB231 from "IFB231-OLUWASAYO-MOSES"), as staff write it in ONT descriptions.
    for (const r of [c.accountRef, c.name]) { const n = accountNumber(r); if (n) add(byRef, n, c.id); }
  }
  return { byWord, byPhone, byRef, customers: new Map(customers.map((c) => [c.id, c])) };
}
export type MatchIndex = ReturnType<typeof buildIndex>;

/**
 * Up to 3 customers this description probably belongs to, best first. A name
 * counts when all of a 1–2 word name, or at least 2 words of a longer one, are
 * in the description; a phone number (last 10 digits) or an account / PPPoE name
 * written without punctuation counts on its own and scores higher.
 */
export function suggestFor(description: string | null, index: MatchIndex): Suggestion[] {
  if (!description) return [];
  const ws = words(description);
  const scores = new Map<string, { score: number; reasons: string[] }>();
  const bump = (id: string, score: number, reason: string) => { const s = scores.get(id) ?? { score: 0, reasons: [] }; s.score += score; s.reasons.push(reason); scores.set(id, s); };
  // Phone: any run of 10+ digits whose last 10 match.
  for (const run of description.match(/\d[\d\s-]{8,}\d/g) ?? []) {
    const d = digits(run); if (d.length >= 10) for (const id of index.byPhone.get(d.slice(-10)) ?? []) bump(id, 5, "phone number");
  }
  // Account number or PPPoE name, ignoring punctuation (e.g. "tn00012" for TN-00012).
  const squashed = new Set([...ws.map((w) => w.replace(/[^a-z0-9]/g, "")), description.toLowerCase().replace(/[^a-z0-9]/g, "")]);
  for (const [ref, ids] of index.byRef) if ([...squashed].some((w) => w === ref || (ref.length >= 6 && containsRef(w, ref)))) for (const id of new Set(ids)) bump(id, 4, "account / PPPoE name");
  // Name words.
  const hits = new Map<string, number>();
  for (const w of new Set(ws)) for (const id of index.byWord.get(w) ?? []) hits.set(id, (hits.get(id) ?? 0) + 1);
  for (const [id, n] of hits) {
    const c = index.customers.get(id)!; const total = new Set(nameWords(c.name)).size;
    if ((total <= 2 && n === total && total > 0) || (total > 2 && n >= 2)) bump(id, n === total ? 3 : 2, `name (${n} of ${total} words)`);
  }
  return [...scores.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 3).map(([id, s]) => {
    const c = index.customers.get(id)!;
    return { customerId: id, accountRef: c.accountRef, name: c.name, score: s.score, reason: s.reasons.join(" + ") };
  });
}

/** A suggestion strong and clear enough to tick by default: not tied with another customer. */
export const isConfident = (list: Suggestion[]) => list.length > 0 && list[0].score >= 3 && (list.length === 1 || list[0].score > list[1].score);

export type ImportLine = { line: number; serial: string | null; ref: string | null };
const SERIAL_COLS = ["serial", "sn", "ontserial", "onuserial", "serialnumber", "ont", "onu"];
const REF_COLS = ["account", "accountnumber", "accountref", "customer", "customerid", "username", "pppoe", "pppoeusername", "login"];

/** A list with a serial column and an account / PPPoE column (header names are flexible). */
export function parseMatchCsv(text: string): { rows: ImportLine[]; error: string | null } {
  const table = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  if (table.length < 2) return { rows: [], error: "The list needs a header row and at least one line." };
  const head = table[0].map((h) => h.toLowerCase().replace(/[^a-z]/g, ""));
  const si = head.findIndex((h) => SERIAL_COLS.includes(h));
  const ri = head.findIndex((h) => REF_COLS.includes(h));
  if (si < 0 || ri < 0) return { rows: [], error: "Name the columns, e.g. serial,account (or serial,username)." };
  return { error: null, rows: table.slice(1).map((r, i) => ({ line: i + 2, serial: normalizeSerial(r[si]), ref: (r[ri] ?? "").trim() || null })) };
}
