import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { backupHealth, failureText } from "@/lib/backups";

const now = new Date("2026-12-02T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
const run = (kind: string, ok: boolean, h: number, extra: { copyOk?: boolean | null; detail?: string | null } = {}) =>
  ({ kind, ok, finishedAt: hoursAgo(h), copyOk: extra.copyOk ?? null, detail: extra.detail ?? null, file: null });

describe("backup health", () => {
  it("all well: last night's backup, copied, restore test this week", () => {
    const h = backupHealth([run("BACKUP", true, 10, { copyOk: true }), run("BACKUP", true, 34, { copyOk: true }), run("RESTORE_TEST", true, 60)], now);
    expect(h).toMatchObject({ state: "ok", copy: "ok", test: "ok", problems: [] });
    expect(h.lastGood).toEqual(hoursAgo(10));
  });

  it("failed, late, never, and what is missing", () => {
    expect(backupHealth([], now)).toMatchObject({ state: "never", test: "never", copy: "off" });
    const failed = backupHealth([run("BACKUP", false, 10, { detail: "pg_dump failed" }), run("BACKUP", true, 34, { copyOk: true }), run("RESTORE_TEST", true, 60)], now);
    expect(failed.state).toBe("failed");
    expect(failed.problems).toEqual(["The last backup failed: pg_dump failed.", "No good backup for 34 hours."]);
    const late = backupHealth([run("BACKUP", true, 50, { copyOk: true }), run("RESTORE_TEST", true, 50)], now);
    expect(late.state).toBe("late");
    expect(late.problems).toEqual(["No good backup for 2 days."]);
    const local = backupHealth([run("BACKUP", true, 2, { copyOk: false }), run("RESTORE_TEST", false, 200, { detail: "Table Customer is empty in the restored copy" })], now);
    expect(local).toMatchObject({ state: "ok", copy: "failed", test: "failed" });
    expect(local.problems).toEqual(["The last backup was not copied to the second location.", "The last restore test failed: Table Customer is empty in the restored copy."]);
    expect(backupHealth([run("BACKUP", true, 2), run("RESTORE_TEST", true, 24 * 9)], now).problems).toEqual(["Backups are only on this computer: set up a second location.", "The weekly restore test is overdue."]);
  });

  it("alert wording", () => {
    expect(failureText(run("BACKUP", false, 1, { detail: "pg_dump failed" }))).toBe("Last night's database backup failed: pg_dump failed");
    expect(failureText(run("BACKUP", true, 1, { copyOk: false, detail: "Copy to the second location failed" }))).toBe("Last night's backup was not copied to the second location: Copy to the second location failed");
    expect(failureText(run("RESTORE_TEST", false, 1))).toBe("The weekly restore test failed.");
  });
});

// The retention rules live in the backup script (it runs in the database image); checked here
// wherever a POSIX shell with GNU date is available (Linux, Git Bash).
const shell = spawnSync("sh", ["-c", "date -u -d 20261201 +%G-%V"], { encoding: "utf8" });
describe.skipIf(shell.status !== 0 || shell.stdout.trim() !== "2026-49")("backup retention (scripts/db-backup.sh plan)", () => {
  it("keeps the newest of 7 days, 4 weeks and 6 months; ignores other files", () => {
    const names: string[] = [];
    for (let i = 0; i < 200; i++) {
      const d = new Date(Date.UTC(2026, 11, 1) - i * 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
      names.push(`fiberops-${d}T003000Z.dump`);
    }
    names.push("fiberops-20261201T150000Z.dump", "pre-deploy-20261101.dump", "last-success");
    const out = spawnSync("sh", ["scripts/db-backup.sh", "plan"], { input: names.join("\n") + "\n", encoding: "utf8", env: { ...process.env, BACKUP_KEEP_DAILY: "7", BACKUP_KEEP_WEEKLY: "4", BACKUP_KEEP_MONTHLY: "6" } });
    expect(out.status).toBe(0);
    const deleted = new Set(out.stdout.split("\n").filter(Boolean));
    const kept = names.filter((n) => n.startsWith("fiberops-") && !deleted.has(n)).map((n) => n.slice(9, 24)).sort();
    expect(kept).toEqual([
      "20260731T003000", "20260831T003000", "20260930T003000", "20261031T003000", // months
      "20261115T003000", "20261122T003000", // Sundays (weeks)
      "20261125T003000", "20261126T003000", "20261127T003000", "20261128T003000", "20261129T003000", "20261130T003000", // days
      "20261201T150000", // today's newest
    ]);
    expect(deleted.has("fiberops-20261201T003000Z.dump")).toBe(true); // an older one on the same day
  });
});
