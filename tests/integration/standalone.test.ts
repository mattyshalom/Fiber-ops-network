import { beforeAll, describe, expect, it } from "vitest";
import { GET as outage } from "@/app/api/billing/outage/route";
import { GET as listIncidents, POST as openIncident } from "@/app/api/incidents/route";
import { PATCH as changeIncident } from "@/app/api/incidents/[id]/route";
import { GET as joinInfo } from "@/app/api/join/[orgId]/route";
import { GET as overview } from "@/app/api/operations/overview/route";
import { clearModuleCache } from "@/lib/modules";
import { prisma } from "@/lib/prisma";
import { createOrg, readJson, request, signInAs } from "./helpers";

/** Modules standing alone (docs/p11-modules.md §6, slice M3). */
let noc: Awaited<ReturnType<typeof createOrg>>; // incidents + monitoring + subscribers, no map
let customerId = "";
let deviceId = "";

beforeAll(async () => {
  noc = await createOrg("Standalone NOC");
  await prisma.organization.update({ where: { id: noc.id }, data: { modules: ["core", "incidents", "monitoring", "subscribers"], settings: { requests: { enabled: true } } } });
  clearModuleCache();
  customerId = (await prisma.customer.create({ data: { organizationId: noc.id, accountRef: `SA-${noc.tag}`, name: "Ngozi Eze", status: "ACTIVE" } })).id;
  deviceId = (await prisma.nmsDevice.create({ data: { organizationId: noc.id, name: `OLT-${noc.tag}`, kind: "OLT", managementIp: "10.9.9.9" } })).id;
});

const base = { title: "Fibre cut on Allen Avenue", description: "Several customers down since 09:00.", category: "CABLE_DAMAGE", severity: "HIGH" };

describe("incidents without the map", () => {
  it("opens an incident about customers only, or a monitored device", async () => {
    await signInAs(noc.users.CUSTOMER_SUPPORT);
    const a = await readJson<{ id: string; asset: unknown; customers: unknown[] }>(await openIncident(request("/x", { body: { ...base, customerIds: [customerId] } })));
    expect(a.status).toBe(201);
    expect(a.body.asset).toBeNull();
    expect(a.body.customers).toHaveLength(1);
    const b = await readJson<{ id: string; device: { name: string } }>(await openIncident(request("/x", { body: { ...base, deviceId } })));
    expect(b.status).toBe(201);
    expect(b.body.device.name).toBe(`OLT-${noc.tag}`);
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: b.body.id, action: "INCIDENT_REPORTED" } });
    expect((audit.details as { label: string }).label).toBe(`OLT-${noc.tag} · Fibre cut on Allen Avenue`);
  });

  it("needs at least one of asset, device or customers", async () => {
    await signInAs(noc.users.CUSTOMER_SUPPORT);
    expect((await openIncident(request("/x", { body: base })))!.status).toBe(400);
    expect((await openIncident(request("/x", { body: { ...base, deviceId: "00000000-0000-4000-8000-000000000000" } })))!.status).toBe(404);
  });

  it("lists them with the devices to choose from, and works them through the queue", async () => {
    await signInAs(noc.users.CUSTOMER_SUPPORT);
    const list = await readJson<{ devices: Array<{ id: string }>; incidents: Array<{ id: string; version: number; asset: unknown }> }>(await listIncidents());
    expect(list.body.devices.map((d) => d.id)).toEqual([deviceId]);
    const one = list.body.incidents.find((i) => i.asset === null)!;
    const sent = await changeIncident(request("/x", { method: "PATCH", body: { action: "SEND_TO_NOC", version: one.version, assignedToId: noc.users.NOC_ENGINEER.id } }), { params: Promise.resolve({ id: one.id }) });
    expect(sent!.status).toBe(200);
  });
});

describe("other modules standing alone", () => {
  it("overview leaves out fieldwork without the network module", async () => {
    await signInAs(noc.users.ORG_ADMIN);
    const r = await readJson<{ incidentAccess: boolean; surveyAccess: boolean }>(await overview());
    expect(r.body).toMatchObject({ incidentAccess: true, surveyAccess: false });
  });

  it("sign-up page: coverage is checked by staff without network records", async () => {
    const r = await readJson<{ covered: boolean | null }>(await joinInfo(request(`/api/join/${noc.id}?lat=6.6&lng=3.35`), { params: Promise.resolve({ orgId: noc.id }) }));
    expect(r.status).toBe(200);
    expect(r.body.covered).toBeNull();
  });

  it("outage notices need incidents", async () => {
    await signInAs(noc.users.ORG_ADMIN);
    expect((await outage())!.status).toBe(200);
    await prisma.organization.update({ where: { id: noc.id }, data: { modules: ["core", "monitoring", "subscribers"] } });
    clearModuleCache(noc.id);
    expect((await outage())!.status).toBe(404);
    const r = await readJson<{ incidentAccess: boolean }>(await overview());
    expect(r.body.incidentAccess).toBe(false);
  });
});
