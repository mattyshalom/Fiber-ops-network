import { beforeEach, describe, expect, it } from "vitest";
import { GET, POST } from "@/app/api/updates/route";
import { DELETE } from "@/app/api/updates/[id]/route";
import { POST as CHECK } from "@/app/api/updates/check/route";
import { currentVersion } from "@/lib/app-version";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs, type Role } from "./helpers";

/** One-click updates, the app's side (docs/p14-updates.md). */
type Overview = { current: string; target: { version: string; summary: string; recommended: boolean } | null; available: Array<{ version: string; directFrom: boolean }>;
  updater: { running: boolean; checkRequested: boolean }; active: { id: string; status: string; version: string } | null };

const heartbeat = (at = new Date()) => prisma.nmsWorkerState.upsert({ where: { key: "updater.seenAt" }, create: { key: "updater.seenAt", value: at.toISOString() }, update: { value: at.toISOString() } });

describe("updates", () => {
  let home: Awaited<ReturnType<typeof createOrg>>;
  beforeEach(async () => {
    await prisma.appUpdate.deleteMany({});
    await prisma.appRelease.deleteMany({});
    await prisma.nmsWorkerState.deleteMany({ where: { key: { startsWith: "updater." } } });
    await prisma.organization.updateMany({ where: { isPlatform: true }, data: { isPlatform: false } });
    home = await createOrg("Updates home");
    await prisma.organization.update({ where: { id: home.id }, data: { isPlatform: true } });
    const [maj, min] = currentVersion().split(".").map(Number);
    const v = (m: number) => `${maj}.${min + m}.0`;
    await prisma.appRelease.createMany({ data: [
      { version: v(1), publishedAt: new Date(), notes: [{ type: "feature", text: "Field mapping" }, { type: "fix", text: "Backups catch up" }], image: "ghcr.io/x/fiberops@sha256:aa" },
      { version: v(2), publishedAt: new Date(), notes: [{ type: "security", text: "Patched" }], image: "ghcr.io/x/fiberops@sha256:bb", minFrom: v(1) },
      { version: currentVersion(), publishedAt: new Date(), notes: [], image: "ghcr.io/x/fiberops@sha256:cc" },
    ] });
  });

  it("only the server owner's administrators see or start updates", async () => {
    const other = await createOrg("Updates tenant");
    await signInAs(other.users.ORG_ADMIN);
    expect((await GET())!.status).toBe(403);
    await signInAs(home.users.NOC_ENGINEER);
    expect((await GET())!.status).toBe(403);
    await signInAs(home.users.ORG_ADMIN);
    const r = await readJson<Overview>(await GET());
    expect(r.status).toBe(200);
    // Newer ones only; the newest needs the other first, so the button offers the direct one.
    expect(r.body.available.map((a) => a.directFrom)).toEqual([false, true]);
    expect(r.body.target?.summary).toBe("1 new feature, 1 fix");
    expect(r.body.updater.running).toBe(false);
  });

  it("refuses when the updater is not running, then schedules, blocks a second one, cancels", async () => {
    await signInAs(home.users.ORG_ADMIN);
    const { body } = await readJson<Overview>(await GET());
    const version = body.target!.version;
    expect((await POST(request("/api/updates", { body: { version, when: "now" } })))!.status).toBe(409);
    await heartbeat();
    const made = await readJson<{ id: string; runAt: string }>(await POST(request("/api/updates", { body: { version, when: "tonight" } })));
    expect(made.status).toBe(201);
    expect(new Date(made.body.runAt).getTime()).toBeGreaterThan(Date.now());
    expect((await POST(request("/api/updates", { body: { version, when: "now" } })))!.status).toBe(409);
    expect((await readJson<Overview>(await GET())).body.active?.status).toBe("SCHEDULED");
    expect(await prisma.auditEvent.count({ where: { organizationId: home.id, action: "APP_UPDATE_REQUESTED" } })).toBe(1);
    expect((await DELETE(request(`/api/updates/${made.body.id}`, { method: "DELETE" }), params({ id: made.body.id })))!.status).toBe(200);
    expect((await readJson<Overview>(await GET())).body.active).toBeNull();
    // Running updates cannot be cancelled.
    await prisma.appUpdate.update({ where: { id: BigInt(made.body.id) }, data: { status: "RUNNING" } });
    expect((await DELETE(request(`/api/updates/${made.body.id}`, { method: "DELETE" }), params({ id: made.body.id })))!.status).toBe(409);
  });

  it("refuses versions that are not newer, unknown, or need another first", async () => {
    await heartbeat();
    await signInAs(home.users.ORG_ADMIN);
    const { body } = await readJson<Overview>(await GET());
    expect((await POST(request("/api/updates", { body: { version: currentVersion(), when: "now" } })))!.status).toBe(404);
    expect((await POST(request("/api/updates", { body: { version: "99.0.0", when: "now" } })))!.status).toBe(404);
    const needsFirst = body.available.find((a) => !a.directFrom)!.version;
    expect((await POST(request("/api/updates", { body: { version: needsFirst, when: "now" } })))!.status).toBe(409);
  });

  it("an old heartbeat counts as not running; Check now asks the updater", async () => {
    await heartbeat(new Date(Date.now() - 60 * 60_000));
    const platformAdmin = await prisma.user.create({ data: { organizationId: home.id, email: `pa-${home.tag}@it.invalid`, displayName: "Operator", role: "PLATFORM_ADMIN", passwordHash: "x" } });
    await signInAs({ id: platformAdmin.id, email: platformAdmin.email, name: platformAdmin.displayName, organizationId: home.id, role: "PLATFORM_ADMIN" as Role });
    expect((await readJson<Overview>(await GET())).body.updater.running).toBe(false);
    expect((await CHECK())!.status).toBe(202);
    expect((await readJson<Overview>(await GET())).body.updater.checkRequested).toBe(true);
  });
});
