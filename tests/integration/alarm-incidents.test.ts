import { beforeAll, describe, expect, it } from "vitest";
import { GET as settingsGet, PUT as settingsPut } from "@/app/api/nms/alarm-incidents/route";
import { GET as alarmImpact } from "@/app/api/nms/alarms/[id]/impact/route";
import { POST as openIncident } from "@/app/api/incidents/route";
import { planOutageNotices } from "@/lib/billing/outage";
import { runAlarmIncidents } from "@/lib/nms/alarm-incidents";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * T3: monitoring alarms open incidents (docs/p13-operations-platform-plan.md).
 *   PoP ─FEED─ FAT ─ customers Ada, Bayo (FAT ports). olt-1 at the PoP: pon1 lights FEED; pon2 lights nothing.
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

beforeAll(async () => {
  a = await createOrg("AutoInc A");
  b = await createOrg("AutoInc B");
  const o = a.id; const t = a.tag;
  const point = { type: "Point", coordinates: [3.6, 6.7] };
  const pop = await prisma.asset.create({ data: { organizationId: o, code: `POP-${t}`, name: "PoP", type: "POP", status: "INSTALLED", geometry: point } });
  const fat = await prisma.asset.create({ data: { organizationId: o, code: `FAT-${t}`, name: "FAT", type: "FAT", status: "INSTALLED", geometry: point } });
  const cable = await prisma.asset.create({ data: { organizationId: o, code: `FEED-${t}`, name: "Feed", type: "CABLE", status: "INSTALLED", geometry: { type: "LineString", coordinates: [[3.6, 6.7], [3.61, 6.71]] } } });
  const strand = await prisma.fiberStrand.create({ data: { organizationId: o, cableId: cable.id, number: 1 } });
  const atPop = await prisma.fiberEndpoint.create({ data: { organizationId: o, strandId: strand.id, end: "A", assetId: pop.id } });
  await prisma.fiberEndpoint.create({ data: { organizationId: o, strandId: strand.id, end: "B", assetId: fat.id } });
  const [ada, bayo] = await Promise.all(["Ada", "Bayo"].map((name, i) => prisma.customer.create({ data: { organizationId: o, accountRef: `AI-${i}-${t}`, name } })));
  await prisma.fatPort.createMany({ data: [
    { organizationId: o, fatId: fat.id, number: 1, customerId: ada.id, strandId: strand.id },
    { organizationId: o, fatId: fat.id, number: 2, customerId: bayo.id, strandId: strand.id },
  ] });
  const olt = await prisma.nmsDevice.create({ data: { organizationId: o, name: "olt-1", kind: "OLT", managementIp: "10.47.0.2", siteAssetId: pop.id } });
  const pon1 = await prisma.nmsInterface.create({ data: { organizationId: o, deviceId: olt.id, ifIndex: 1, name: "pon1", adminStatus: "up", operStatus: "down", fiberEndpointId: atPop.id } });
  const pon2 = await prisma.nmsInterface.create({ data: { organizationId: o, deviceId: olt.id, ifIndex: 2, name: "pon2", adminStatus: "up", operStatus: "down" } });
  const other = await prisma.nmsDevice.create({ data: { organizationId: o, name: "sw-9", kind: "SWITCH", managementIp: "10.47.0.9" } });
  Object.assign(ids, { pop: pop.id, fat: fat.id, ada: ada.id, bayo: bayo.id, olt: olt.id, pon1: pon1.id, pon2: pon2.id, other: other.id });
});

const alarm = (data: { deviceId: string; type: string; title: string; interfaceId?: string; openedAt?: Date; suppressedReason?: string; organizationId?: string }) =>
  prisma.nmsAlarm.create({ data: { organizationId: data.organizationId ?? a.id, severity: "MAJOR", openedAt: data.openedAt ?? ago(10), interfaceId: data.interfaceId ?? null, suppressedReason: data.suppressedReason ?? null, deviceId: data.deviceId, type: data.type, title: data.title } });
const put = (body: unknown) => settingsPut(request("/x", { method: "PUT", body }));

describe("settings", () => {
  it("are off by default; only administrators change them, audited", async () => {
    await signInAs(a.users.NOC_ENGINEER);
    expect((await readJson<{ enabled: boolean; delayMinutes: number; types: string[] }>(await settingsGet())).body).toMatchObject({ enabled: false, delayMinutes: 5, types: ["DEVICE_DOWN", "PON_LOS", "PON_POWER", "INTERFACE_DOWN"] });
    expect((await put({ enabled: true, delayMinutes: 5, types: ["DEVICE_DOWN"] }))!.status).toBe(403);
    await signInAs(a.users.ORG_ADMIN);
    expect((await put({ enabled: true, delayMinutes: 0, types: ["DEVICE_DOWN"] }))!.status).toBe(400);
    expect((await put({ enabled: true, delayMinutes: 5, types: [] }))!.status).toBe(400);
    expect(await prisma.auditEvent.count({ where: { organizationId: a.id, action: "ALARM_INCIDENT_SETTINGS_UPDATED" } })).toBe(0);
  });

  it("while off, alarms open nothing", async () => {
    ids.offAlarm = (await alarm({ deviceId: ids.other, type: "DEVICE_DOWN", title: "sw-9 is down", openedAt: ago(60) })).id;
    await runAlarmIncidents();
    expect(await prisma.incident.count({ where: { organizationId: a.id } })).toBe(0);
    await prisma.nmsAlarm.update({ where: { id: ids.offAlarm }, data: { state: "CLEARED", clearedAt: new Date() } });
  });
});

describe("opening incidents from alarms", () => {
  beforeAll(async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await put({ enabled: true, delayMinutes: 5, types: ["DEVICE_DOWN", "PON_LOS", "PON_POWER", "INTERFACE_DOWN"] }))!.status).toBe(200);
    // Outage notices to customers are on for this organization: they must still not go out.
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: a.id } });
    await prisma.organization.update({ where: { id: a.id }, data: { settings: { ...(org.settings as object), outageNotices: { enabled: true, delayMinutes: 0, quietFrom: "00:00", quietTo: "00:00" } } } });
  });

  it("waits for the delay, skips suppressed alarms, then opens one NOC incident with the customers", async () => {
    ids.young = (await alarm({ deviceId: ids.olt, type: "DEVICE_DOWN", title: "olt-1 is down", openedAt: ago(2) })).id;
    ids.suppressed = (await alarm({ deviceId: ids.other, type: "DEVICE_DOWN", title: "sw-9 is down again", openedAt: ago(30), suppressedReason: "MAINTENANCE" })).id;
    expect((await runAlarmIncidents()).opened).toBe(0);
    await prisma.nmsAlarm.update({ where: { id: ids.young }, data: { openedAt: ago(10) } });
    expect((await runAlarmIncidents()).opened).toBe(1);

    const incident = await prisma.incident.findFirstOrThrow({ where: { organizationId: a.id }, include: { customers: true, alarms: true } });
    expect(incident).toMatchObject({ fromAlarm: true, currentTeam: "NOC", customerNoticesOff: true, reportedById: null, deviceId: ids.olt, category: "EQUIPMENT_FAILURE", servingPopId: ids.pop, assetId: ids.fat });
    expect(new Set(incident.customers.map((c) => c.customerId))).toEqual(new Set([ids.ada, ids.bayo]));
    expect(incident.alarms.map((x) => x.id)).toEqual([ids.young]);
    expect(incident.description).toMatch(/Opened automatically by network monitoring/);
    expect(await prisma.nmsAlarmEvent.count({ where: { alarmId: ids.young, kind: "NOTE", note: { startsWith: "Incident opened automatically" } } })).toBe(1);
    expect((await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: ids.suppressed } })).incidentId).toBeNull();
    ids.incident = incident.id;

    // Customers are not messaged automatically about it.
    await planOutageNotices(new Date());
    expect(await prisma.outageNotice.count({ where: { incidentId: incident.id } })).toBe(0);
  });

  it("further alarms of the same device join it; a second pass changes nothing", async () => {
    ids.pon1Down = (await alarm({ deviceId: ids.olt, type: "PON_LOS", interfaceId: ids.pon1, title: "pon1: 2 ONTs lost signal" })).id;
    const r = await runAlarmIncidents();
    expect(r).toMatchObject({ opened: 0, joined: 1 });
    expect(await prisma.incident.count({ where: { organizationId: a.id } })).toBe(1);
    expect((await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: ids.pon1Down } })).incidentId).toBe(ids.incident);
    expect(await prisma.auditEvent.count({ where: { entityId: ids.incident, action: "INCIDENT_ALARM_JOINED" } })).toBe(1);
    expect(await runAlarmIncidents()).toMatchObject({ opened: 0, joined: 0, skipped: 0 });
  });

  it("a port that feeds nothing recorded opens nothing, and says why", async () => {
    ids.pon2Down = (await alarm({ deviceId: ids.olt, type: "INTERFACE_DOWN", interfaceId: ids.pon2, title: "pon2 is down" })).id;
    expect((await runAlarmIncidents()).skipped).toBe(1);
    const row = await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: ids.pon2Down } });
    expect(row.incidentId).toBeNull();
    expect(row.incidentDecidedAt).not.toBeNull();
    expect(await prisma.nmsAlarmEvent.count({ where: { alarmId: ids.pon2Down, note: { contains: "feeds no recorded fibre" } } })).toBe(1);
  });

  it("when every alarm clears the incident says so (and staff resolve it); if one returns, that is noted too", async () => {
    await prisma.nmsAlarm.updateMany({ where: { id: { in: [ids.young, ids.pon1Down] } }, data: { state: "CLEARED", clearedAt: new Date() } });
    expect((await runAlarmIncidents()).cleared).toBe(1);
    const cleared = await prisma.incident.findUniqueOrThrow({ where: { id: ids.incident } });
    expect(cleared.alarmsClearedAt).not.toBeNull();
    expect(cleared.status).toBe("OPEN"); // never resolved by itself
    await prisma.nmsAlarm.update({ where: { id: ids.young }, data: { state: "OPEN", clearedAt: null } });
    expect((await runAlarmIncidents()).cleared).toBe(1);
    expect((await prisma.incident.findUniqueOrThrow({ where: { id: ids.incident } })).alarmsClearedAt).toBeNull();
    expect(await prisma.auditEvent.findMany({ where: { entityId: ids.incident, action: { in: ["INCIDENT_ALARMS_CLEARED", "INCIDENT_ALARM_RETURNED"] } }, select: { action: true }, orderBy: { createdAt: "asc" } }))
      .toEqual([{ action: "INCIDENT_ALARMS_CLEARED" }, { action: "INCIDENT_ALARM_RETURNED" }]);
  });

  it("the alarm view shows the linked incident instead of offering a second one", async () => {
    await signInAs(a.users.ORG_ADMIN);
    const res = await readJson<{ incident: { canOpen: boolean; linked: { id: string; fromAlarm: boolean } | null } }>(await alarmImpact(request("/x"), params({ id: ids.young })));
    expect(res.body.incident).toMatchObject({ canOpen: false, linked: { id: ids.incident, fromAlarm: true } });
  });

  it("an incident opened by hand from an alarm is linked to it, so none is opened automatically", async () => {
    const portAlarm = await alarm({ deviceId: ids.olt, type: "INTERFACE_DOWN", interfaceId: ids.pon1, title: "pon1 flapped", openedAt: ago(1) });
    await signInAs(a.users.CUSTOMER_SUPPORT);
    const draft = (await readJson<{ incident: { draft: Record<string, unknown> } }>(await alarmImpact(request("/x"), params({ id: portAlarm.id })))).body.incident.draft;
    const created = await readJson<{ id: string }>(await openIncident(request("/api/incidents", { method: "POST", body: { ...draft, alarmId: portAlarm.id } })));
    expect(created.status).toBe(201);
    expect((await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: portAlarm.id } })).incidentId).toBe(created.body.id);
    await prisma.nmsAlarm.update({ where: { id: portAlarm.id }, data: { openedAt: ago(30) } });
    expect((await runAlarmIncidents()).opened).toBe(0);
  });

  it("never reaches across organizations", async () => {
    const theirs = await alarm({ organizationId: b.id, deviceId: (await prisma.nmsDevice.create({ data: { organizationId: b.id, name: "b-olt", kind: "OLT", managementIp: "10.48.0.2" } })).id, type: "DEVICE_DOWN", title: "b-olt is down" });
    await runAlarmIncidents();
    expect(await prisma.incident.count({ where: { organizationId: b.id } })).toBe(0); // B has not turned it on
    await signInAs(b.users.ORG_ADMIN);
    expect((await alarmImpact(request("/x"), params({ id: ids.young })))!.status).toBe(404);
    expect((await prisma.nmsAlarm.findUniqueOrThrow({ where: { id: theirs.id } })).incidentId).toBeNull();
  });
});
