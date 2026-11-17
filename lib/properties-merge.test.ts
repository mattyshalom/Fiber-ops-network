import { describe, it, expect } from "vitest";
import { mergeTopLevelProperties, snapshotHash, stableStringify } from "./properties-merge";

describe("properties-merge", () => {
  it("merges top-level keys without clobbering siblings", () => {
    const existing = { pop: { a: 1, nested: { x: 1 } }, closure: { c: 1 } };
    const merged = mergeTopLevelProperties(existing, { pop: { b: 2, nested: { y: 2 } } });
    expect((merged.pop as Record<string, unknown>).a).toBe(1);
    expect((merged.pop as Record<string, unknown>).b).toBe(2);
    expect((merged.pop as Record<string, unknown>).nested).toEqual({ x: 1, y: 2 });
    expect((merged.closure as Record<string, unknown>).c).toBe(1);
  });

  it("stable hash is deterministic", () => {
    const a = { b: 1, a: 2 };
    const b = { a: 2, b: 1 };
    expect(stableStringify(a)).toBe(stableStringify(b));
    expect(snapshotHash(a)).toBe(snapshotHash(b));
  });
});