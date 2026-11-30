import { afterEach, beforeAll, describe, expect, it } from "vitest";
import snmp from "net-snmp";
import { GET as opsGet, POST as opsPost } from "@/app/api/nms/operations/route";
import { POST as decide } from "@/app/api/nms/operations/[id]/route";
import { GET as provGet, POST as provPost, PUT as provPut } from "@/app/api/nms/provisioning/route";
import { VSOL_ONT, VSOL_ONT_MODEL } from "@/lib/nms/olt-vsol";
import { readConfig, readStatus, VSOL_PROFILE } from "@/lib/nms/onts";
import type { Session } from "@/lib/nms/snmp-walk";
import { prisma } from "@/lib/prisma";
import { runNextOperation } from "@/lib/provisioning/runner";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * T5: ONU provisioning on a VSOL OLT. Preview stage — previews, requests and approvals; the
 * runner does nothing unless sending is switched on, and here it only talks to fakes.
 */
type Row = { oid: string; type: number; value: unknown };
let table: Row[] = [];
const S = snmp.ObjectType.OctetString; const I = snmp.ObjectType.Integer;
const cmp = (x: string, y: string) => { const p = x.split(".").map(Number), q = y.split(".").map(Number); for (let j = 0; j < Math.min(p.length, q.length); j++) if (p[j] !== q[j]) return p[j] - q[j]; return p.length - q.length; };
const fakeSnmp = {
  getBulk(oids: string[], _n: number, max: number, cb: (e: Error | null, vb?: unknown[]) => void) {
    const next = table.filter((r) => cmp(r.oid, oids[0]) > 0).slice(0, max);
    setImmediate(() => cb(null, [next.length ? next : [{ oid: oids[0], type: snmp.ObjectType.EndOfMibView, value: null }]]));
  },
  close() {},
} as unknown as Session;
/** The OLT's ONU list on PON 1. */
function olt(onus: Array<{ onu: number; serial: string; name?: string }>) {
  table = onus.flatMap((o) => [
    { oid: `${VSOL_ONT.runStatus}.1.${o.onu}`, type: I, value: 1 }, { oid: `${VSOL_ONT.lastDownReason}.1.${o.onu}`, type: S, value: Buffer.from("N/A") },
    { oid: `${VSOL_ONT.name}.1.${o.onu}`, type: S, value: Buffer.from(o.name ?? "N/A") }, { oid: `${VSOL_ONT.serial}.1.${o.onu}`, type: S, value: Buffer.from(o.serial) },
    { oid: `${VSOL_ONT_MODEL}.1.${o.onu}`, type: S, value: Buffer.from("unknown") },
  ]).sort((x, y) => cmp(x.oid, y.oid));
}

let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
let deviceId = ""; let discoveryId = ""; let customerId = "";
const dev = () => ({ id: deviceId, organizationId: a.id, name: `VSOL-${a.tag}`, managementIp: "x", snmpPort: 161, snmpCredentials: "x" });
const post = (body: unknown) => opsPost(request("/api/nms/operations", { method: "POST", body }));
const preview = async (body: Record<string, unknown>) => readJson<{ commands: string[]; summary: string; destructive: boolean; warnings: string[]; sending: boolean; error?: string }>(await post({ action: "preview", deviceId, ...body }));

beforeAll(async () => {
  a = await createOrg("Prov A");
  b = await createOrg("Prov B");
  const d = await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `VSOL-${a.tag}`, kind: "OLT", vendor: "Vsol", managementIp: "10.253.2.2", state: "UP", snmpCredentials: "x" } });
  deviceId = d.id;
  await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId, ifIndex: 4, name: "GPON0/1", adminStatus: "up", operStatus: "up" } });
  olt([{ onu: 1, serial: "VSOL00000001" }, { onu: 2, serial: "VSOL00000002", name: "IFB-OLD" }]);
  await readStatus(dev(), fakeSnmp, VSOL_PROFILE); await readConfig(dev(), fakeSnmp, VSOL_PROFILE);
  customerId = (await prisma.customer.create({ data: { organizationId: a.id, accountRef: `PV-${a.tag}`, name: "Ada Obi" } })).id;
  discoveryId = (await prisma.ontDiscovery.create({ data: { organizationId: a.id, deviceId, serial: "ZTEGCAFE0001", source: "UNREGISTERED", stage: "UNREGISTERED", ponIfIndex: 4, intendedCustomerId: customerId } })).id;
  await prisma.user.updateMany({ where: { id: { in: [a.users.NOC_ENGINEER.id, a.users.ORG_ADMIN.id] } }, data: { totpEnabledAt: new Date() } });
});
afterEach(() => { delete process.env.FIBEROPS_DEVICE_SEND; });

describe("ONU provisioning (preview stage)", () => {
  it("previews registering a waiting ONU: next free ONU number, the customer's account as name; nothing stored", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await preview({ kind: "ONU_AUTHORIZE", discoveryId, profile: "HG-4GE", vlan: 100 });
    expect(r.status).toBe(200);
    expect(r.body.commands).toEqual(["configure terminal", "interface gpon 0/1", "onu add 3 profile HG-4GE sn ZTEGCAFE0001", `onu 3 desc PV-${a.tag}`,
      "onu 3 service-port 1 gemport 1 uservlan 100 vlan 100", "onu 3 portvlan veip 1 mode tag vlan 100", "exit", "exit", "write"]);
    expect(r.body).toMatchObject({ destructive: false, sending: false });
    expect(await prisma.deviceOperation.count({ where: { deviceId } })).toBe(0);
  });

  it("refuses a serial already on the network, a used ONU number, a profile not in the list", async () => {
    expect((await preview({ kind: "ONU_AUTHORIZE", ponIfIndex: 4, serial: "vsol00000002", profile: "P" })).status).toBe(409);
    expect((await preview({ kind: "ONU_AUTHORIZE", discoveryId, profile: "P", onu: 2 })).body.error).toMatch(/ONU 2 is already used/);
    await signInAs(a.users.ORG_ADMIN);
    expect((await provPut(request("/x", { method: "PUT", body: { profiles: ["HG-4GE"], defaultVlan: 100, templates: {} } }))).status).toBe(200);
    expect((await preview({ kind: "ONU_AUTHORIZE", discoveryId, profile: "OTHER" })).body.error).toMatch(/your organization's ONU profiles/);
  });

  it("field engineers cannot ask for changes; another organization cannot see the OLT", async () => {
    await signInAs(a.users.ENGINEER);
    expect((await post({ action: "preview", deviceId, kind: "ONU_REBOOT", ontId: discoveryId })).status).toBe(403);
    await signInAs(b.users.ORG_ADMIN);
    expect((await preview({ kind: "ONU_AUTHORIZE", discoveryId, profile: "HG-4GE" })).status).toBe(404);
  });

  it("requests need changes allowed on the OLT; registering is approved at once but waits (sending is off)", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const req = { action: "request", deviceId, kind: "ONU_AUTHORIZE", discoveryId, profile: "HG-4GE" };
    expect(await readJson(await post(req))).toMatchObject({ status: 409, body: { error: expect.stringMatching(/not allowed/) } });
    await signInAs(a.users.ORG_ADMIN);
    expect((await provPost(request("/x", { method: "POST", body: { action: "writes", deviceId, enabled: true } })))!.status).toBe(200);
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ status: string; sending: boolean }>(await post(req));
    expect(r).toMatchObject({ status: 201, body: { status: "APPROVED", sending: false } });
    expect((await post(req)).status).toBe(409); // one open request per ONU
    expect(await runNextOperation()).toBeNull(); // nothing is sent in the preview stage
    const op = await prisma.deviceOperation.findFirstOrThrow({ where: { deviceId, kind: "ONU_AUTHORIZE" } });
    expect(op.status).toBe("APPROVED");
    expect(op.target).toMatchObject({ serial: "ZTEGCAFE0001", onu: 3, customerId, discoveryId, vlan: 100 });
  });

  it("removing an ONU waits for someone else (an admin or a NOC engineer) to approve", async () => {
    const ont = await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId, ontId: 1 } });
    const p = await preview({ kind: "ONU_REMOVE", ontId: ont.id });
    expect(p.body).toMatchObject({ destructive: true, commands: expect.arrayContaining(["no onu 1"]) });
    const r = await readJson<{ id: string; status: string }>(await post({ action: "request", deviceId, kind: "ONU_REMOVE", ontId: ont.id }));
    expect(r.body.status).toBe("AWAITING_APPROVAL");
    expect((await decide(request("/x", { method: "POST", body: { action: "approve" } }), params({ id: r.body.id })))!.status).toBe(403); // own request
    await signInAs(a.users.ORG_ADMIN);
    expect((await decide(request("/x", { method: "POST", body: { action: "approve" } }), params({ id: r.body.id })))!.status).toBe(200);
    const list = await readJson<{ operations: Array<{ id: string; status: string; approvedBy: { displayName: string } | null }>; me: { canApprove: boolean } }>(await opsGet(request(`/api/nms/operations?deviceId=${deviceId}`)));
    expect(list.body.operations.find((o) => o.id === r.body.id)).toMatchObject({ status: "APPROVED", approvedBy: expect.anything() });
    await decide(request("/x", { method: "POST", body: { action: "cancel", note: "test over" } }), params({ id: r.body.id }));
  });

  it("templates can be corrected by an administrator; bad ones are refused; changes are audited", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await provPut(request("/x", { method: "PUT", body: { profiles: ["HG-4GE"], defaultVlan: 100, templates: { ONU_REBOOT: ["onu {onu} reboot {serial}"] } } }))).status).toBe(400);
    expect((await provPut(request("/x", { method: "PUT", body: { profiles: ["HG-4GE"], defaultVlan: 100, templates: { ONU_REBOOT: ["interface gpon {pon}", "onu reboot {onu}"] } } }))).status).toBe(200);
    const ont = await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId, ontId: 2 } });
    expect((await preview({ kind: "ONU_REBOOT", ontId: ont.id })).body.commands).toEqual(["interface gpon 0/1", "onu reboot 2"]);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "PROVISIONING_SETTINGS_UPDATED" } })).toBe(2);
  });

  it("the OLT login is stored encrypted and never returned", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await provPost(request("/x", { method: "POST", body: { action: "login", deviceId, login: { protocol: "TELNET", username: "noc", password: "s3cret-olt" } } })))!.status).toBe(200);
    const row = await prisma.nmsDevice.findUniqueOrThrow({ where: { id: deviceId } });
    expect(row.cliCredentials).not.toContain("s3cret-olt");
    expect(row).toMatchObject({ cliProtocol: "TELNET", cliPort: 23, cliCredentialHint: "Telnet user noc" });
    const view = await readJson(await provGet());
    expect(JSON.stringify(view.body)).not.toContain("s3cret");
    expect(JSON.stringify(view.body)).not.toContain(row.cliCredentials!);
  });

  it("once sending is on (spare-port test), the runner sends the previewed commands, reads back, and links the customer", async () => {
    process.env.FIBEROPS_DEVICE_SEND = "true";
    const sent: string[] = [];
    const cli = async () => ({ run: async (c: string) => { sent.push(c); return ""; }, close() {} });
    // After the commands the OLT lists the new ONU as number 3.
    olt([{ onu: 1, serial: "VSOL00000001" }, { onu: 2, serial: "VSOL00000002", name: "IFB-OLD" }, { onu: 3, serial: "ZTEGCAFE0001", name: `PV-${a.tag}` }]);
    const r = await runNextOperation({ cli, snmp: () => fakeSnmp, waitMs: 0 });
    expect(r?.status).toBe("DONE");
    expect(sent[2]).toBe("onu add 3 profile HG-4GE sn ZTEGCAFE0001");
    expect(await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId, ontId: 3 } })).toMatchObject({ customerId, matchedBy: "MANUAL" });
    expect(await prisma.ontDiscovery.findUniqueOrThrow({ where: { id: discoveryId } })).toMatchObject({ stage: "REGISTERED" });
  });

  it("a command the OLT refuses stops the run; it is failed, not retried", async () => {
    process.env.FIBEROPS_DEVICE_SEND = "true";
    await signInAs(a.users.NOC_ENGINEER);
    const ont = await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId, ontId: 2 } });
    await post({ action: "request", deviceId, kind: "ONU_RENAME", ontId: ont.id, name: "IFB-NEW" });
    const sent: string[] = [];
    const cli = async () => ({ run: async (c: string) => { sent.push(c); return c.includes("desc") ? "% Unknown command." : ""; }, close() {} });
    expect((await runNextOperation({ cli, snmp: () => fakeSnmp, waitMs: 0 }))?.status).toBe("FAILED");
    expect(sent.at(-1)).toBe("onu 2 desc IFB-NEW");
    const op = await prisma.deviceOperation.findFirstOrThrow({ where: { deviceId, kind: "ONU_RENAME" } });
    expect(op.verifyNote).toMatch(/refused/);
    expect(op.output).toContain("% Unknown command.");
    expect(await runNextOperation({ cli, snmp: () => fakeSnmp, waitMs: 0 })).toBeNull();
  });
});

describe("Huawei and ZTE OLTs (T12, unverified, preview only)", () => {
  let huawei = ""; let zte = "";
  beforeAll(async () => {
    huawei = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `MA5800-${a.tag}`, kind: "OLT", vendor: "Huawei", managementIp: "10.253.5.2", state: "UP" } })).id;
    await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: huawei, ifIndex: 4194312192, name: "GPON 0/1/0", adminStatus: "up", operStatus: "up" } });
    await prisma.nmsOnt.create({ data: { organizationId: a.id, deviceId: huawei, ponIfIndex: 4194312192, ontId: 0, serial: "HWTC00000001", status: "ONLINE" } });
    zte = (await prisma.nmsDevice.create({ data: { organizationId: a.id, name: `C320-${a.tag}`, kind: "OLT", vendor: "ZTE", managementIp: "10.253.5.3", state: "UP" } })).id;
    await prisma.nmsInterface.create({ data: { organizationId: a.id, deviceId: zte, ifIndex: 268501248, name: "gpon-olt_1/2/3", adminStatus: "up", operStatus: "up" } });
  });

  it("previews Huawei commands: the next free ONT id from 0, the serial in hex, and a warning that they are unverified", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    const r = await readJson<{ commands: string[]; warnings: string[]; error?: string }>(await post({ action: "preview", deviceId: huawei, kind: "ONU_AUTHORIZE", ponIfIndex: 4194312192, serial: "HWTC12AB34CD", profile: "FTTH_100M", vlan: 100, name: "TEST-1" }));
    expect(r.status).toBe(200);
    expect(r.body.commands).toContain("ont add 0 1 sn-auth 4857544312AB34CD omci ont-lineprofile-name FTTH_100M ont-srvprofile-name FTTH_100M desc TEST-1");
    expect(r.body.commands).toContain("service-port vlan 100 gpon 0/1/0 ont 1 gemport 1 multi-service user-vlan 100 tag-transform translate");
    expect(r.body.warnings.join(" ")).toMatch(/Huawei.*not yet checked/);
    const ont = await prisma.nmsOnt.findFirstOrThrow({ where: { deviceId: huawei, ontId: 0 } });
    expect((await readJson<{ commands: string[] }>(await post({ action: "preview", deviceId: huawei, kind: "ONU_REBOOT", ontId: ont.id }))).body.commands).toEqual(["config", "interface gpon 0/1", "ont reset 0 0", "quit", "quit"]);
  });

  it("previews ZTE registration; ZTE ONUs are not read yet, so other changes have no ONU to work on", async () => {
    const r = await readJson<{ commands: string[] }>(await post({ action: "preview", deviceId: zte, kind: "ONU_AUTHORIZE", ponIfIndex: 268501248, serial: "ZTEGC1234567", profile: "ZTE-F660", name: "TEST-2" }));
    expect(r.body.commands.slice(0, 3)).toEqual(["configure terminal", "interface gpon-olt_1/2/3", "onu 1 type ZTE-F660 sn ZTEGC1234567"]);
    expect((await post({ action: "preview", deviceId: zte, kind: "ONU_REBOOT", ontId: discoveryId }))!.status).toBe(404);
  });

  it("each make's profiles and templates are saved apart; the VSOL ones are untouched", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await provPut(request("/x", { method: "PUT", body: { vendor: "HUAWEI", profiles: ["FTTH_100M"], defaultVlan: 100, templates: { ONU_REBOOT: ["config", "interface gpon {frame}/{slot}", "ont reset {port} {onu}", "quit"] } } }))).status).toBe(200);
    const v = await readJson<{ profiles: string[]; vendors: Record<string, { profiles: string[]; changed: string[]; verified: boolean }>; olts: Array<{ id: string; provisioningVendor: string; verified: boolean }> }>(await provGet());
    expect(v.body.profiles).toEqual(["HG-4GE"]);
    expect(v.body.vendors.HUAWEI).toMatchObject({ profiles: ["FTTH_100M"], changed: ["ONU_REBOOT"], verified: false });
    expect(v.body.olts.find((o) => o.id === zte)).toMatchObject({ provisioningVendor: "ZTE", verified: false });
    await signInAs(a.users.NOC_ENGINEER);
    expect((await readJson<{ error: string }>(await post({ action: "preview", deviceId: huawei, kind: "ONU_AUTHORIZE", ponIfIndex: 4194312192, serial: "HWTC12AB34CE", profile: "OTHER" }))).body.error).toMatch(/your organization's ONU profiles/);
  });
});
