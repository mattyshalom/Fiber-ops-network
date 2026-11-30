import { beforeAll, describe, expect, it } from "vitest";
import { GET as listGet, POST as act } from "@/app/api/nms/config-backups/route";
import { GET as versionGet } from "@/app/api/nms/config-backups/[id]/route";
import { runConfigBackups } from "@/lib/config-backup/service";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/** T7: nightly configuration backup, from fake devices (reads only). */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
let router = ""; let olt = "";
let exportText = "";
const rest = async () => exportText;
const DAY = new Date("2026-11-30T12:00:00Z"); // 13:00 in Lagos: not the backup window
const NIGHT = new Date("2026-12-01T01:30:00Z"); // 02:30 in Lagos
const post = (body: unknown) => act(request("/api/nms/config-backups", { method: "POST", body }));
const EXPORT = (stamp: string, extra = "") => `# ${stamp} by RouterOS 7.16.1\n# software id = ABCD-1234\n/interface bridge\nadd name=bridge1\n/ppp secret\nadd name=ada password=Ada123 profile=10M\n/ip address\nadd address=10.1.1.1/24 interface=bridge1\n${extra}`;

beforeAll(async () => {
  a = await createOrg("Backup A");
  b = await createOrg("Backup B");
  router = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `CORE-${a.tag}`, kind: "ROUTER", vendor: "MikroTik", sysObjectId: "1.3.6.1.4.1.14988.1", managementIp: "10.253.3.1", state: "UP" } })).id;
  olt = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `OLT-${a.tag}`, kind: "OLT", vendor: "Vsol", managementIp: "10.253.3.2", state: "UP" } })).id;
  await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `SW-${a.tag}`, kind: "SWITCH", vendor: "TP-Link", managementIp: "10.253.3.3", state: "UP" } });
  await prisma.user.update({ where: { id: a.users.ORG_ADMIN.id }, data: { totpEnabledAt: new Date() } });
});

type List = { devices: Array<{ id: string; name: string; needs: string; loginOk: boolean; configBackup: boolean; versions: number; unreviewed: number; configBackupError: string | null }> };
const list = async () => (await readJson<List>(await listGet(request("/api/nms/config-backups")))).body;

describe("configuration backup (reads only)", () => {
  it("lists MikroTik routers and VSOL OLTs, each with the login it needs; off by default", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const l = await list();
    expect(l.devices.map((d) => [d.id, d.needs, d.configBackup, d.loginOk])).toEqual(expect.arrayContaining([[olt, "TELNET", false, false], [router, "REST", false, false]]));
    expect(l.devices).toHaveLength(2); // the switch has no backup method
  });

  it("only administrators turn it on, after a login of the right kind is saved (with two-step sign-in)", async () => {
    expect((await post({ action: "enable", deviceId: router, enabled: true })).status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await post({ action: "enable", deviceId: router, enabled: true })).status).toBe(409);
    expect((await post({ action: "login", deviceId: router, login: { protocol: "TELNET", username: "x", password: "y" } })).status).toBe(400);
    await prisma.user.update({ where: { id: a.users.ORG_ADMIN.id }, data: { totpEnabledAt: null } });
    expect((await post({ action: "login", deviceId: router, login: { protocol: "REST", username: "backup", password: "pw-123" } })).status).toBe(403);
    await prisma.user.update({ where: { id: a.users.ORG_ADMIN.id }, data: { totpEnabledAt: new Date() } });
    expect((await post({ action: "login", deviceId: router, login: { protocol: "REST", username: "backup", password: "pw-123" } })).status).toBe(200);
    expect((await post({ action: "enable", deviceId: router, enabled: true })).status).toBe(200);
    expect((await prisma.nmsDevice.findUniqueOrThrow({ where: { id: router } })).cliPort).toBe(443);
  });

  it("the first read keeps a version, with nothing to review; outside the night nothing runs unasked", async () => {
    exportText = EXPORT("2026-11-30 12:00:00");
    expect(await runConfigBackups(DAY, { rest })).toEqual([]);
    expect((await post({ action: "now", deviceId: router })).status).toBe(200);
    expect(await runConfigBackups(DAY, { rest })).toEqual([expect.objectContaining({ result: "FIRST" })]);
    expect(await runConfigBackups(DAY, { rest })).toEqual([]);
    const v = await prisma.deviceConfigBackup.findFirstOrThrow({ where: { deviceId: router } });
    expect(v).toMatchObject({ method: "MIKROTIK_EXPORT", trigger: "MANUAL", added: null, lines: 7 });
    expect(v.content).not.toContain("Ada123");
    expect(v.reviewedAt).not.toBeNull();
  });

  it("at night it reads again; a new timestamp alone is not a change", async () => {
    exportText = EXPORT("2026-12-01 02:30:00");
    expect(await runConfigBackups(NIGHT, { rest })).toEqual([expect.objectContaining({ result: "UNCHANGED" })]);
    expect(await prisma.deviceConfigBackup.count({ where: { deviceId: router } })).toBe(1);
    expect(await runConfigBackups(new Date(NIGHT.getTime() + 3_600_000), { rest })).toEqual([]); // once a night
  });

  it("a change keeps a new version and opens a warning alarm; the screen shows it with secrets masked", async () => {
    exportText = EXPORT("2026-12-02 02:30:00", "/ip route\nadd gateway=10.1.1.254\n").replace("profile=10M", "profile=20M");
    expect(await runConfigBackups(new Date(NIGHT.getTime() + 86_400_000), { rest })).toEqual([expect.objectContaining({ result: "CHANGED" })]);
    const latest = await prisma.deviceConfigBackup.findFirstOrThrow({ where: { deviceId: router }, orderBy: { takenAt: "desc" } });
    expect(latest).toMatchObject({ trigger: "SCHEDULE", added: 3, removed: 1, reviewedAt: null });
    expect(await prisma.nmsAlarm.findFirst({ where: { deviceId: router, type: "CONFIG_CHANGED", state: "OPEN" } })).toMatchObject({ severity: "WARNING", title: expect.stringMatching(/\+3 −1/) });
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ text: string; diff: { added: number; removed: number; hunks: Array<{ lines: Array<{ op: string; text: string }> }> } }>(await versionGet(request(`/x/${latest.id}`), params({ id: latest.id })));
    expect(r.body.text).not.toContain("Ada123");
    expect(r.body.text).toContain("password=••••");
    expect(r.body.diff.hunks.flatMap((h) => h.lines).filter((l) => l.op !== " ").map((l) => `${l.op}${l.text}`)).toEqual(
      ["-add name=ada password=•••• profile=10M", "+add name=ada password=•••• profile=20M", "+/ip route", "+add gateway=10.1.1.254"]);
  });

  it("the full text with secrets is a download for administrators with two-step sign-in, audited", async () => {
    const latest = await prisma.deviceConfigBackup.findFirstOrThrow({ where: { deviceId: router }, orderBy: { takenAt: "desc" } });
    expect((await versionGet(request(`/x/${latest.id}?raw=1`), params({ id: latest.id })))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    const raw = await versionGet(request(`/x/${latest.id}?raw=1`), params({ id: latest.id }));
    expect(raw!.headers.get("content-disposition")).toMatch(/attachment; filename=".*\.rsc"/);
    expect(await raw!.text()).toContain("password=Ada123");
    expect(await prisma.auditEvent.count({ where: { action: "CONFIG_BACKUP_DOWNLOADED", entityId: latest.id } })).toBe(1);
    await signInAs(b.users.ORG_ADMIN);
    expect((await versionGet(request(`/x/${latest.id}`), params({ id: latest.id })))!.status).toBe(404);
  });

  it("reviewing clears the alarm", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await post({ action: "review", deviceId: router })).status).toBe(200);
    expect(await prisma.nmsAlarm.findFirst({ where: { deviceId: router, type: "CONFIG_CHANGED", state: { not: "CLEARED" } } })).toBeNull();
    expect((await list()).devices.find((d) => d.id === router)).toMatchObject({ versions: 2, unreviewed: 0 });
  });

  it("the VSOL OLT is read over Telnet with show running-config; a refusal is shown, not stored", async () => {
    await signInAs(a.users.ORG_ADMIN);
    await post({ action: "login", deviceId: olt, login: { protocol: "TELNET", username: "ro", password: "pw" } });
    await post({ action: "enable", deviceId: olt, enabled: true });
    let answer = "% Unknown command.";
    const sent: string[] = [];
    const cli = async () => ({ run: async (c: string) => { sent.push(c); return answer; }, close() {} });
    await post({ action: "now", deviceId: olt });
    expect(await runConfigBackups(DAY, { cli, rest })).toEqual([expect.objectContaining({ result: "FAILED", error: expect.stringMatching(/refused/) })]);
    expect((await list()).devices.find((d) => d.id === olt)?.configBackupError).toMatch(/refused/);
    answer = "!\nhostname OLT\nsnmp-server community example-ro ro\ninterface gpon 0/1\n onu 1 type V2802\n!";
    await post({ action: "now", deviceId: olt });
    expect(await runConfigBackups(DAY, { cli, rest })).toEqual([expect.objectContaining({ result: "FIRST" })]);
    expect(sent).toEqual(["show running-config", "show running-config"]);
    expect((await list()).devices.find((d) => d.id === olt)).toMatchObject({ configBackupError: null, versions: 1 });
  });

  it("removing the login turns the backup off", async () => {
    await post({ action: "login", deviceId: olt, login: null });
    expect(await prisma.nmsDevice.findUniqueOrThrow({ where: { id: olt } })).toMatchObject({ configBackup: false, cliCredentials: null });
  });
});
