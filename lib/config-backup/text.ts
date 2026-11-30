import { createHash } from "node:crypto";

/**
 * Configuration text (docs/p13-operations-platform-plan.md T7): normalising, masking secrets for
 * screens, and a line diff. Pure functions.
 */

/**
 * Same configuration → same text: line endings, trailing spaces, and the header lines that carry
 * the time of the export ("# 2026-11-30 02:00:01 by RouterOS 7.16", "# nov/30/2026 …") or an
 * uptime / clock line, so a nightly read with no real change is recognised as unchanged.
 */
export function normalize(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));
  const kept = lines.filter((l) => !/^#\s*(\d{4}-\d{2}-\d{2}|[a-z]{3}\/\d{2}\/\d{4})\s+\d{2}:\d{2}:\d{2}\s+by\s+routeros/i.test(l)
    && !/^!?\s*(current time|system time|uptime|last configuration change|generated)\b.*\d{2}:\d{2}/i.test(l));
  while (kept.length && !kept[0].trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  return kept.join("\n");
}

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Secrets shown as ••••: values after password / secret / key / community / psk words, in
 * MikroTik (password=x, secret="x", authentication-key=x) and CLI styles
 * (snmp-server community x, username admin password 0 x). For screens and diffs only.
 */
export function maskSecrets(text: string) {
  return text.split("\n").map((line) => /[\w-]=/.test(line)
    // MikroTik style: name=value pairs.
    ? line.replace(/(\b[\w-]*(password|passphrase|secret|psk|pre-shared-key|auth(entication)?-key|priv(acy)?-key|-key)=)("[^"]*"|\S+)/gi, "$1••••")
    // CLI style (OLTs, switches): "<word> [digit] <value>".
    : line.replace(/(\b(password|secret|community|key|cipher)\s+(\d\s+)?)("[^"]*"|\S+)/gi, (m, head: string, word: string, _d, value: string) => (/^(ro|rw|view|read|write|level)$/i.test(value) || (word.toLowerCase() === "key" && /^(chain|string)$/i.test(value)) ? m : `${head}••••`)),
  ).join("\n");
}

export type DiffLine = { op: " " | "+" | "-"; text: string; a?: number; b?: number };

/** Myers line diff: the shortest edit script from a to b (fine for configurations of tens of thousands of lines). */
export function diffLines(a: string[], b: string[]): DiffLine[] {
  const n = a.length, m = b.length, max = n + m;
  const v = new Int32Array(2 * max + 2); const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[max + k - 1] < v[max + k + 1]) ? v[max + k + 1] : v[max + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[max + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  // Walk back through the saved frontiers.
  const out: DiffLine[] = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d]; const k = x - y;
    const prevK = d === 0 ? 0 : k === -d || (k !== d && vd[max + k - 1] < vd[max + k + 1]) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : vd[max + prevK]; const prevY = prevX - prevK;
    while (x > prevX && y > prevY) { out.push({ op: " ", text: a[x - 1], a: x, b: y }); x--; y--; }
    if (d > 0) { if (x === prevX) out.push({ op: "+", text: b[y - 1], b: y }); else out.push({ op: "-", text: a[x - 1], a: x }); }
    x = prevX; y = prevY;
  }
  return out.reverse();
}

export type Hunk = { aStart: number; bStart: number; lines: DiffLine[] };

/** Changes with a few lines of context around each, as hunks; and the counts. */
export function diff(before: string, after: string, context = 3) {
  const lines = diffLines(before ? before.split("\n") : [], after ? after.split("\n") : []);
  const added = lines.filter((l) => l.op === "+").length; const removed = lines.filter((l) => l.op === "-").length;
  const hunks: Hunk[] = [];
  let current: Hunk | null = null; let lastChange = -Infinity;
  lines.forEach((l, i) => {
    if (l.op === " ") return;
    const from = Math.max(0, i - context);
    if (!current || from > lastChange + context + 1) {
      current = { aStart: lines[from].a ?? lines.slice(from).find((x) => x.a)?.a ?? 1, bStart: lines[from].b ?? lines.slice(from).find((x) => x.b)?.b ?? 1, lines: [] };
      hunks.push(current);
      for (let j = from; j < i; j++) current.lines.push(lines[j]);
    } else {
      for (let j = lastChange + 1; j < i; j++) current.lines.push(lines[j]);
    }
    current.lines.push(l); lastChange = i;
    // Trailing context is added when the next change starts or at the end.
  });
  // Trailing context for each hunk.
  for (const h of hunks) {
    const lastIndex = lines.indexOf(h.lines[h.lines.length - 1]);
    for (let j = lastIndex + 1; j < Math.min(lines.length, lastIndex + 1 + context); j++) { if (lines[j].op !== " ") break; h.lines.push(lines[j]); }
  }
  return { added, removed, hunks };
}
