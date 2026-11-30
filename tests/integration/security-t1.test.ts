import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it } from "vitest";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as loginCode } from "@/app/api/auth/login/code/route";
import { GET as mySignIns } from "@/app/api/account/sign-ins/route";
import { GET as twoFactorGet, POST as twoFactorPost } from "@/app/api/account/two-factor/route";
import { GET as orgSignIns } from "@/app/api/admin/sign-ins/route";
import { DELETE as adminReset } from "@/app/api/admin/users/[id]/two-factor/route";
import { GET as securityGet, PUT as securityPut } from "@/app/api/organization/security/route";
import { approveOperation, claimNextOperation, DeviceOperationError, finishOperation, requestOperation, setDeviceWrites, stopOperation } from "@/lib/device-operations";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { codeFor, stepAt } from "@/lib/totp";
import { twoFactorRequiredFor } from "@/lib/two-factor";
import { createOrg, params, readJson, request, signInAs, signOut, type TestUser } from "./helpers";

/** T1: two-step sign-in, sign-in history, device-operation safety (docs/p13-operations-platform-plan.md). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const PASSWORD = "correct horse battery staple";
const jar = () => (globalThis as unknown as { __cookieJar: Map<string, string> }).__cookieJar;

beforeAll(async () => {
  a = await createOrg("Security A");
  b = await createOrg("Security B");
  const hash = await bcrypt.hash(PASSWORD, 4);
  await prisma.user.updateMany({ where: { organizationId: { in: [a.id, b.id] } }, data: { passwordHash: hash } });
});

const signIn = (email: string, password = PASSWORD) => login(request("/api/auth/login", { body: { email, password } }));
const sendCode = (code: string) => loginCode(request("/api/auth/login/code", { body: { code } }));
const tf = (body: Record<string, unknown>) => twoFactorPost(request("/api/account/two-factor", { body }));

/** Turn two-step sign-in on for a user through the real routes; returns the secret and recovery codes. */
async function enroll(user: TestUser) {
  await signInAs(user);
  const start = await readJson<{ secret: string; uri: string; qr: string }>(await tf({ action: "start" }));
  expect(start.status).toBe(200);
  const secret = start.body.secret.replace(/\s/g, "");
  const confirm = await readJson<{ recoveryCodes: string[] }>(await tf({ action: "confirm", code: codeFor(secret, stepAt(Date.now())) }));
  expect(confirm.status).toBe(200);
  return { secret, recoveryCodes: confirm.body.recoveryCodes };
}

describe("sign-in history", () => {
  it("records successes and failures for known accounts, with the device", async () => {
    signOut();
    expect((await signIn(a.users.ENGINEER.email, "wrong password here"))!.status).toBe(401);
    expect((await signIn(a.users.ENGINEER.email))!.status).toBe(200);
    expect((await getSession())?.id).toBe(a.users.ENGINEER.id);
    const mine = await readJson<{ signIns: Array<{ outcome: string; method: string | null }> }>(await mySignIns());
    expect(mine.body.signIns.map((s) => [s.outcome, s.method])).toEqual([["SUCCESS", "PASSWORD"], ["WRONG_PASSWORD", null]]);
  });

  it("administrators see their organization's sign-ins only; others cannot", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await orgSignIns(request("/api/admin/sign-ins")))!.status).toBe(403);
    await signInAs(b.users.ORG_ADMIN);
    expect((await readJson<{ signIns: unknown[] }>(await orgSignIns(request("/api/admin/sign-ins")))).body.signIns).toEqual([]);
    await signInAs(a.users.ORG_ADMIN);
    const failed = await readJson<{ signIns: Array<{ outcome: string; user: { email: string } }> }>(await orgSignIns(request("/api/admin/sign-ins?failed=1")));
    expect(failed.body.signIns.map((s) => [s.outcome, s.user.email])).toEqual([["WRONG_PASSWORD", a.users.ENGINEER.email]]);
  });
});

describe("two-step sign-in", () => {
  let secret = "";
  let recoveryCodes: string[] = [];

  it("is set up with a QR code and turned on only by a right code", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const start = await readJson<{ secret: string; uri: string; qr: string }>(await tf({ action: "start" }));
    expect(start.body.qr).toMatch(/^data:image\/png;base64,/);
    expect(start.body.uri).toMatch(/^otpauth:\/\/totp\/FiberOps%20\(Security%20A/);
    expect((await readJson<{ error: string }>(await tf({ action: "confirm", code: "000000" }))).status).toBe(400);
    expect((await readJson<{ enabled: boolean }>(await twoFactorGet())).body.enabled).toBe(false);
    const enrolled = await enroll(a.users.NOC_ENGINEER);
    secret = enrolled.secret; recoveryCodes = enrolled.recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: a.users.NOC_ENGINEER.id } });
    expect(stored.totpSecret).not.toContain(secret); // encrypted at rest
    expect(stored.totpRecoveryCodes.join()).not.toContain(recoveryCodes[0]); // only hashes
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "TWO_FACTOR_ENABLED", entityId: a.users.NOC_ENGINEER.id } })).toBe(1);
    expect((await readJson<{ enabled: boolean; recoveryCodesLeft: number }>(await twoFactorGet())).body).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
  });

  it("the password alone no longer signs in: a code is needed, once each", async () => {
    signOut();
    const first = await readJson<{ twoFactor?: boolean; user?: unknown }>(await signIn(a.users.NOC_ENGINEER.email));
    expect(first.body).toEqual({ twoFactor: true });
    expect(await getSession()).toBeNull();
    expect((await sendCode("123456"))!.status).toBe(401);
    // The code used to turn it on cannot be used again; the next one works.
    const next = codeFor(secret, stepAt(Date.now()) + 1);
    const ok = await readJson<{ user: { email: string } }>(await sendCode(next));
    expect(ok.status).toBe(200);
    expect((await getSession())?.id).toBe(a.users.NOC_ENGINEER.id);
    // Replaying it fails.
    signOut();
    await signIn(a.users.NOC_ENGINEER.email);
    expect((await sendCode(next))!.status).toBe(401);
    const outcomes = await prisma.loginEvent.findMany({ where: { userId: a.users.NOC_ENGINEER.id }, orderBy: { id: "asc" }, select: { outcome: true, method: true } });
    expect(outcomes.map((o) => o.outcome)).toEqual(["CODE_NEEDED", "WRONG_CODE", "SUCCESS", "CODE_NEEDED", "WRONG_CODE"]);
    expect(outcomes[2].method).toBe("AUTHENTICATOR");
  });

  it("a recovery code signs in once", async () => {
    signOut();
    await signIn(a.users.NOC_ENGINEER.email);
    const r = await readJson<{ recoveryCodesLeft: number }>(await sendCode(recoveryCodes[0].toUpperCase()));
    expect(r.status).toBe(200);
    expect(r.body.recoveryCodesLeft).toBe(9);
    signOut();
    await signIn(a.users.NOC_ENGINEER.email);
    expect((await sendCode(recoveryCodes[0]))!.status).toBe(401);
  });

  it("the code step expires when the account changes meanwhile, and needs the password step first", async () => {
    signOut();
    expect((await readJson<{ restart?: boolean }>(await sendCode("123456"))).body.restart).toBe(true);
    await signIn(a.users.NOC_ENGINEER.email);
    await prisma.user.update({ where: { id: a.users.NOC_ENGINEER.id }, data: { sessionVersion: { increment: 1 } } });
    expect((await readJson<{ restart?: boolean }>(await sendCode(codeFor(secret, stepAt(Date.now()) + 1)))).body.restart).toBe(true);
  });

  it("turning it off needs the password and a code", async () => {
    const eng = await enroll(a.users.ENGINEER);
    expect((await tf({ action: "disable", password: "wrong one", code: codeFor(eng.secret, stepAt(Date.now()) + 1) }))!.status).toBe(403);
    expect((await tf({ action: "disable", password: PASSWORD, code: eng.recoveryCodes[1] }))!.status).toBe(200);
    expect((await readJson<{ enabled: boolean }>(await twoFactorGet())).body.enabled).toBe(false);
  });
});

describe("requiring two-step sign-in, and resets", () => {
  it("an administrator can require it only with their own on; then admins and NOC must have it", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await securityPut(request("/x", { method: "PUT", body: { requireTwoFactor: true } })))!.status).toBe(409);
    await enroll(a.users.ORG_ADMIN);
    expect((await securityPut(request("/x", { method: "PUT", body: { requireTwoFactor: true } })))!.status).toBe(200);
    const s = await readJson<{ requireTwoFactor: boolean; staff: Array<{ id: string; twoFactor: boolean }> }>(await securityGet());
    expect(s.body.requireTwoFactor).toBe(true);
    expect(s.body.staff.find((u) => u.id === a.users.NOC_ENGINEER.id)?.twoFactor).toBe(true);
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: a.id } });
    expect(twoFactorRequiredFor("NOC_ENGINEER", org.settings)).toBe(true);
    expect(twoFactorRequiredFor("ENGINEER", org.settings)).toBe(false);
    // Required: cannot be turned off by the person.
    const admin = await readJson<{ error: string }>(await tf({ action: "disable", password: PASSWORD, code: "000000" }));
    expect(admin.status).toBe(403);
    expect(admin.body.error).toMatch(/requires two-step sign-in/);
    // Non-administrators cannot change the setting.
    await signInAs(a.users.NOC_ENGINEER);
    expect((await securityPut(request("/x", { method: "PUT", body: { requireTwoFactor: false } })))!.status).toBe(403);
  });

  it("an administrator resets a colleague's (lost phone), never an administrator's or another organization's", async () => {
    await signInAs(b.users.ORG_ADMIN);
    expect((await adminReset(request("/x", { method: "DELETE" }), params({ id: a.users.NOC_ENGINEER.id })))!.status).toBe(404);
    await signInAs(a.users.ORG_ADMIN);
    expect((await adminReset(request("/x", { method: "DELETE" }), params({ id: a.users.ORG_ADMIN.id })))!.status).toBe(403);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: a.users.NOC_ENGINEER.id } });
    expect((await adminReset(request("/x", { method: "DELETE" }), params({ id: a.users.NOC_ENGINEER.id })))!.status).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: a.users.NOC_ENGINEER.id } });
    expect(after).toMatchObject({ totpSecret: null, totpEnabledAt: null, totpRecoveryCodes: [] });
    expect(after.sessionVersion).toBe(before.sessionVersion + 1); // signed out everywhere
    expect(await prisma.auditEvent.count({ where: { action: "TWO_FACTOR_RESET_BY_ADMIN", entityId: a.users.NOC_ENGINEER.id } })).toBe(1);
    signOut();
    expect(jar().size).toBe(0);
  });
});

describe("device operations: the only path for changes on equipment", () => {
  let deviceId = "";
  const actor = (u: TestUser) => ({ id: u.id, organizationId: u.organizationId, role: u.role });
  const op = { kind: "ONT_REBOOT", target: { pon: 1, ont: 3 }, summary: "Reboot ONT 3 on PON 1", commands: ["interface gpon 0/1", "onu reboot 3"], destructive: false };
  const fails = async (work: Promise<unknown>, status: number, message?: RegExp) => {
    const error = await work.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(DeviceOperationError);
    expect((error as DeviceOperationError).status).toBe(status);
    if (message) expect((error as Error).message).toMatch(message);
  };

  beforeAll(async () => {
    deviceId = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: "OLT-T1", kind: "OLT", managementIp: "10.99.0.2" } })).id;
    await prisma.user.updateMany({ where: { id: { in: [a.users.NOC_ENGINEER.id, a.users.ORG_ADMIN.id] } }, data: { totpEnabledAt: new Date() } });
  });

  it("changes are off by default; only an administrator with two-step sign-in turns them on", async () => {
    expect((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: deviceId } })).writeEnabled).toBe(false);
    await fails(requestOperation(actor(a.users.NOC_ENGINEER), { deviceId, ...op }), 409, /not allowed on OLT-T1/);
    await fails(setDeviceWrites(actor(a.users.NOC_ENGINEER), deviceId, true), 403);
    await fails(setDeviceWrites(actor(b.users.ORG_ADMIN), deviceId, true), 403); // no two-step sign-in
    await prisma.user.update({ where: { id: b.users.ORG_ADMIN.id }, data: { totpEnabledAt: new Date() } });
    await fails(setDeviceWrites(actor(b.users.ORG_ADMIN), deviceId, true), 404); // another organization
    await setDeviceWrites(actor(a.users.ORG_ADMIN), deviceId, true);
    expect(await prisma.auditEvent.count({ where: { action: "DEVICE_WRITES_ENABLED", entityId: deviceId } })).toBe(1);
  });

  it("requests need an operator with two-step sign-in and valid commands", async () => {
    await fails(requestOperation(actor(a.users.ENGINEER), { deviceId, ...op }), 403);
    await fails(requestOperation(actor(a.users.ORG_ADMIN), { deviceId, ...op, commands: ["onu reboot 3\nreboot"] }), 400);
    await prisma.user.update({ where: { id: a.users.NOC_ENGINEER.id }, data: { totpEnabledAt: null } });
    await fails(requestOperation(actor(a.users.NOC_ENGINEER), { deviceId, ...op }), 403, /two-step sign-in/);
    await prisma.user.update({ where: { id: a.users.NOC_ENGINEER.id }, data: { totpEnabledAt: new Date() } });
  });

  it("non-destructive runs once approved by itself; DONE only when read back", async () => {
    const r = await requestOperation(actor(a.users.NOC_ENGINEER), { deviceId, ...op });
    expect(r.status).toBe("APPROVED");
    const claimed = await claimNextOperation();
    expect(claimed?.id).toBe(r.id);
    expect(claimed?.status).toBe("RUNNING");
    expect(await finishOperation(r.id, { output: "ok", ran: true, verified: false })).toBe("FAILED");
    const row = await prisma.deviceOperation.findUniqueOrThrow({ where: { id: r.id } });
    expect(row.verifyNote).toMatch(/did not confirm/);
  });

  it("destructive waits for a different administrator; one running per device; nothing retried", async () => {
    const del = await requestOperation(actor(a.users.ORG_ADMIN), { deviceId, ...op, kind: "ONT_DELETE", summary: "Delete ONT 3", commands: ["no onu 3"], destructive: true });
    expect(del.status).toBe("AWAITING_APPROVAL");
    expect(await claimNextOperation()).toBeNull();
    await fails(approveOperation(actor(a.users.ORG_ADMIN), del.id), 403, /Someone other/);
    await fails(approveOperation(actor(a.users.ENGINEER), del.id), 403);
    // A second administrator in the organization approves (a NOC engineer may too; see below).
    const second = await prisma.user.create({ data: { organizationId: a.id, email: `admin2-${a.tag}@it.invalid`, displayName: "Admin Two", role: "ORG_ADMIN", passwordHash: "x", totpEnabledAt: new Date() } });
    await approveOperation({ id: second.id, organizationId: a.id, role: "ORG_ADMIN" }, del.id);
    const reboot = await requestOperation(actor(a.users.NOC_ENGINEER), { deviceId, ...op });
    expect((await claimNextOperation())?.id).toBe(del.id);
    expect(await claimNextOperation()).toBeNull(); // the device is busy
    expect(await finishOperation(del.id, { output: "done", ran: true, verified: true })).toBe("DONE");
    expect((await claimNextOperation())?.id).toBe(reboot.id);
    // A run with no result is failed after the time limit, never retried.
    await prisma.deviceOperation.update({ where: { id: reboot.id }, data: { startedAt: new Date(Date.now() - 20 * 60_000) } });
    expect(await claimNextOperation()).toBeNull();
    expect((await prisma.deviceOperation.findUniqueOrThrow({ where: { id: reboot.id } })).status).toBe("FAILED");
  });

  it("rejecting, cancelling, expiry, and turning changes off stop what has not run", async () => {
    const one = await requestOperation(actor(a.users.ORG_ADMIN), { deviceId, ...op, destructive: true, summary: "One" });
    await fails(stopOperation(actor(a.users.ENGINEER), one.id, "reject"), 403);
    await fails(stopOperation(actor(a.users.ORG_ADMIN), one.id, "reject"), 403, /Cancel your own/);
    await stopOperation(actor(a.users.NOC_ENGINEER), (await requestOperation(actor(a.users.NOC_ENGINEER), { deviceId, ...op, destructive: true, summary: "Mine" })).id, "cancel");
    const old = await requestOperation(actor(a.users.ORG_ADMIN), { deviceId, ...op, destructive: true, summary: "Old" });
    await prisma.deviceOperation.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    await claimNextOperation();
    expect((await prisma.deviceOperation.findUniqueOrThrow({ where: { id: old.id } })).status).toBe("EXPIRED");
    await setDeviceWrites(actor(a.users.ORG_ADMIN), deviceId, false);
    expect((await prisma.deviceOperation.findUniqueOrThrow({ where: { id: one.id } })).status).toBe("CANCELLED");
    const statuses = await prisma.deviceOperation.groupBy({ by: ["status"], where: { deviceId }, _count: true });
    expect(Object.fromEntries(statuses.map((s) => [s.status, s._count]))).toEqual({ FAILED: 2, DONE: 1, CANCELLED: 2, EXPIRED: 1 });
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, entityType: "DeviceOperation" } })).toBeGreaterThanOrEqual(10);
  });
});
