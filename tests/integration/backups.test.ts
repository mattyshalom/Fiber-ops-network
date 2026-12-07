import { beforeAll, describe, expect, it } from "vitest";
import { GET as status } from "@/app/api/platform/backups/route";
import { sendBackupAlerts } from "@/lib/backups";
import type { OutgoingMessage } from "@/lib/nms/notify";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, signInAs, type Role } from "./helpers";

/** Database backups (2026-12-01): the platform console's view and the alerts to the operator. */
let home: Awaited<ReturnType<typeof createOrg>>;
let operator: { id: string; email: string; name: string; organizationId: string; role: Role };
const now = new Date("2026-12-02T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

function fakeSenders() {
  const sent: Array<{ to: string; message: OutgoingMessage }> = [];
  return { sent, senders: { EMAIL: async (to: string, message: OutgoingMessage) => { sent.push({ to, message }); } } };
}

beforeAll(async () => {
  // Backup runs are server-wide; this file owns them in the test database.
  await prisma.backupRun.deleteMany({});
  await prisma.backupAlert.deleteMany({});
  // Platform homes left by earlier test files would also be told; this file wants its operator alone.
  await prisma.organization.updateMany({ where: { isPlatform: true }, data: { isPlatform: false } });
  home = await createOrg("Backups home");
  await prisma.organization.update({ where: { id: home.id }, data: { isPlatform: true } });
  const u = await prisma.user.create({ data: { organizationId: home.id, email: `backup-op-${home.tag}@it.invalid`, displayName: "Operator", role: "PLATFORM_ADMIN", passwordHash: "x" } });
  operator = { id: u.id, email: u.email, name: u.displayName, organizationId: home.id, role: "PLATFORM_ADMIN" as Role };
});

describe("database backups", () => {
  it("nothing recorded: no alert (backups not set up on this server)", async () => {
    const { sent, senders } = fakeSenders();
    expect(await sendBackupAlerts(senders, now)).toEqual({ sent: 0, failed: 0, errors: [] });
    expect(sent).toHaveLength(0);
  });

  it("the platform console shows health and recent runs; others are refused", async () => {
    await prisma.backupRun.createMany({ data: [
      { kind: "BACKUP", ok: true, startedAt: hoursAgo(34.1), finishedAt: hoursAgo(34), file: "fiberops-20261201T013000Z.dump", bytes: BigInt(1_200_000), sha256: "a".repeat(64), copyOk: true, alertedAt: now },
      { kind: "RESTORE_TEST", ok: true, startedAt: hoursAgo(33.9), finishedAt: hoursAgo(33.8), file: "fiberops-20261201T013000Z.dump", counts: { Customer: 38 }, alertedAt: now },
      { kind: "BACKUP", ok: false, startedAt: hoursAgo(10.1), finishedAt: hoursAgo(10), detail: "pg_dump failed" },
    ] });
    await signInAs(home.users.ORG_ADMIN);
    expect((await status())!.status).toBe(403);
    await signInAs(operator);
    const r = await readJson<{ health: { state: string; copy: string; test: string; problems: string[] }; runs: Array<{ kind: string; ok: boolean; bytes: number | null }> }>((await status())!);
    expect(r.status).toBe(200);
    expect(r.body.health).toMatchObject({ state: "failed", copy: "ok", test: "ok" });
    expect(r.body.health.problems[0]).toBe("The last backup failed: pg_dump failed.");
    expect(r.body.runs.map((x) => [x.kind, x.ok])).toEqual([["BACKUP", false], ["RESTORE_TEST", true], ["BACKUP", true]]);
    expect(r.body.runs[2].bytes).toBe(1_200_000);
  });

  it("a failure and a late backup reach the operator once; quiet hours hold them", async () => {
    // Quiet hours first: nothing sent, nothing marked.
    await prisma.nmsAlertPreference.create({ data: { userId: operator.id, organizationId: home.id, quietStart: "00:00", quietEnd: "23:59", timeZone: "Africa/Lagos" } });
    const quiet = fakeSenders();
    await sendBackupAlerts(quiet.senders, now);
    expect(quiet.sent.filter((s) => s.to === operator.email)).toHaveLength(0);
    expect(await prisma.backupRun.count({ where: { ok: false, alertedAt: null } })).toBe(1);

    await prisma.nmsAlertPreference.update({ where: { userId: operator.id }, data: { quietStart: null, quietEnd: null } });
    const first = fakeSenders();
    await sendBackupAlerts(first.senders, now);
    const mine = first.sent.filter((s) => s.to === operator.email);
    expect(mine).toHaveLength(1);
    expect(mine[0].message.subject).toBe("[FiberOps backups] 2 problems with database backups");
    expect(mine[0].message.text).toContain("Last night's database backup failed: pg_dump failed");
    expect(mine[0].message.text).toContain("No good database backup for 34 hours.");

    // Same state an hour later: already told.
    const again = fakeSenders();
    await sendBackupAlerts(again.senders, new Date(now.getTime() + 3_600_000));
    expect(again.sent).toHaveLength(0);
    // A day later, still no good backup: the late alert repeats (the old failure does not).
    const later = fakeSenders();
    await sendBackupAlerts(later.senders, new Date(now.getTime() + 25 * 3_600_000));
    const next = later.sent.filter((s) => s.to === operator.email);
    expect(next.map((s) => s.message.subject)).toEqual(["[FiberOps backups] No good database backup for 2 days. Check that the backup service is running."]);
  });

  it("a backup kept here but not copied is alerted; a good one ends the late alerts", async () => {
    await prisma.backupRun.create({ data: { kind: "BACKUP", ok: true, startedAt: hoursAgo(-26), finishedAt: hoursAgo(-26.1), file: "fiberops-20261203T013000Z.dump", copyOk: false, detail: "Copy to the second location failed" } });
    const s = fakeSenders();
    await sendBackupAlerts(s.senders, hoursAgo(-27));
    expect(s.sent.filter((x) => x.to === operator.email).map((x) => x.message.subject)).toEqual(["[FiberOps backups] Last night's backup was not copied to the second location: Copy to the second location failed"]);
  });
});
