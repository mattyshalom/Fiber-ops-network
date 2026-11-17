import { createHash } from "crypto";

function deepMergeObjects(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const prev = out[key];
      out[key] = (prev && typeof prev === "object" && !Array.isArray(prev))
        ? deepMergeObjects(prev as Record<string, unknown>, value as Record<string, unknown>)
        : deepMergeObjects({}, value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function mergeTopLevelProperties(existing: Record<string, unknown> | null | undefined, patch: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const base = (existing && typeof existing === "object" && !Array.isArray(existing)) ? { ...existing } : {};
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return base;
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const prev = base[key];
      base[key] = (prev && typeof prev === "object" && !Array.isArray(prev))
        ? deepMergeObjects(prev as Record<string, unknown>, value as Record<string, unknown>)
        : deepMergeObjects({}, value as Record<string, unknown>);
    } else {
      base[key] = value;
    }
  }
  return base;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function snapshotHash(snapshot: unknown): string {
  return createHash("sha256").update(stableStringify(snapshot)).digest("hex");
}
