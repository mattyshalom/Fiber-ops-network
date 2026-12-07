import { describe, expect, it } from "vitest";
import { compareVersions, currentVersion, isNewer, parseVersion } from "@/lib/app-version";
import { nextNightSlot, readNotes, summarize } from "@/lib/updates";

describe("versions", () => {
  it("orders numerically, not as text", () => {
    expect(isNewer("1.10.0", "1.9.3")).toBe(true);
    expect(isNewer("1.4.0", "1.4.0")).toBe(false);
    expect(compareVersions("v2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(parseVersion("1.4.0-beta")).toBeNull();
  });
  it("uses the image's version, else package.json's", () => {
    expect(currentVersion({ FIBEROPS_VERSION: "1.4.2" })).toBe("1.4.2");
    expect(parseVersion(currentVersion({ FIBEROPS_VERSION: "" }))).not.toBeNull();
    expect(currentVersion({ FIBEROPS_VERSION: "garbage" })).toBe(currentVersion({}));
  });
});

describe("release notes", () => {
  it("keeps only well-formed notes and summarises them", () => {
    const notes = readNotes([{ type: "feature", text: "Field mapping" }, { type: "feature", text: "Updates" }, { type: "fix", text: "Backups catch up" }, { type: "evil", text: "x" }, "junk", { type: "fix" }]);
    expect(notes).toHaveLength(3);
    expect(summarize(notes)).toBe("2 new features, 1 fix");
    expect(summarize([{ type: "security", text: "a" }])).toBe("1 security fix");
  });
});

describe("tonight", () => {
  it("is the next 01:00 in Lagos (UTC+1), at least 10 minutes away", () => {
    expect(nextNightSlot(new Date("2026-12-07T10:00:00Z"), "Africa/Lagos").toISOString()).toBe("2026-12-08T00:00:00.000Z");
    // 00:55 Lagos: tonight's 01:00 is too close, so tomorrow night.
    expect(nextNightSlot(new Date("2026-12-07T23:55:00Z"), "Africa/Lagos").toISOString()).toBe("2026-12-09T00:00:00.000Z");
    // 00:30 Lagos: still tonight.
    expect(nextNightSlot(new Date("2026-12-07T23:30:00Z"), "Africa/Lagos").toISOString()).toBe("2026-12-08T00:00:00.000Z");
  });
});
