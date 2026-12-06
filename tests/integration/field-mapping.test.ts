import { describe, expect, it } from "vitest";
import { POST as createAsset } from "@/app/api/assets/route";
import { PATCH as updateAsset } from "@/app/api/assets/[id]/route";
import { POST as createCustomer } from "@/app/api/customers/route";
import { PATCH as updateCustomer } from "@/app/api/customers/[id]/route";
import { PATCH as updateStaff } from "@/app/api/incidents/routing/route";
import { prisma } from "@/lib/prisma";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

const point = (lng: number, lat: number) => ({ type: "Point", coordinates: [lng, lat] });

/** Field mapping (2026-12-06): selected Engineers add customers and boxes and correct positions. */
describe("field mapping engineers", () => {
  it("an Engineer without the privilege cannot add or move anything", async () => {
    const a = await createOrg("Field map off");
    const box = await prisma.asset.create({ data: { organizationId: a.id, code: `FAT-${a.tag}`, name: "FAT", type: "FAT", status: "INSTALLED", geometry: point(3.6, 6.6) } });
    await signInAs(a.users.ENGINEER);
    expect((await createAsset(request("/api/assets", { method: "POST", body: { code: `F2-${a.tag}`, name: "New", type: "FAT", geometry: point(3.61, 6.61) } })))!.status).toBe(403);
    expect((await updateAsset(request(`/api/assets/${box.id}`, { method: "PATCH", body: { geometry: point(3.62, 6.62), version: box.version } }), params({ id: box.id })))!.status).toBe(403);
    expect((await createCustomer(request("/api/customers", { method: "POST", body: { accountRef: `C-${a.tag}`, name: "Ade" } })))!.status).toBe(403);
  });

  it("an administrator grants it to an Engineer only, and it is audited", async () => {
    const a = await createOrg("Field map grant");
    await signInAs(a.users.ORG_ADMIN);
    const ok = await updateStaff(request("/api/incidents/routing", { method: "PATCH", body: { userId: a.users.ENGINEER.id, role: "ENGINEER", fieldMapper: true } }));
    expect(ok!.status).toBe(200);
    expect((await prisma.user.findUnique({ where: { id: a.users.ENGINEER.id } }))?.fieldMapper).toBe(true);
    const audit = await prisma.auditEvent.findFirst({ where: { organizationId: a.id, entityId: a.users.ENGINEER.id }, orderBy: { createdAt: "desc" } });
    expect(JSON.stringify(audit?.details)).toContain("fieldMapping");
    const planner = await updateStaff(request("/api/incidents/routing", { method: "PATCH", body: { userId: a.users.NETWORK_PLANNER.id, role: "NETWORK_PLANNER", fieldMapper: true } }));
    expect(planner!.status).toBe(400);
    // Moving the Engineer to another role drops the privilege.
    await updateStaff(request("/api/incidents/routing", { method: "PATCH", body: { userId: a.users.ENGINEER.id, role: "CUSTOMER_SUPPORT" } }));
    expect((await prisma.user.findUnique({ where: { id: a.users.ENGINEER.id } }))?.fieldMapper).toBe(false);
  });

  it("with the privilege: adds boxes and customers, moves boxes and customers, nothing more", async () => {
    const a = await createOrg("Field map on");
    await prisma.user.update({ where: { id: a.users.ENGINEER.id }, data: { fieldMapper: true } });
    const installed = await prisma.asset.create({ data: { organizationId: a.id, code: `FDT-${a.tag}`, name: "FDT", type: "FDT", status: "COMMISSIONED", geometry: point(3.6, 6.6) } });
    const pop = await prisma.asset.create({ data: { organizationId: a.id, code: `POP-${a.tag}`, name: "PoP", type: "POP", status: "COMMISSIONED", geometry: point(3.5, 6.5) } });
    const unplaced = await prisma.customer.create({ data: { organizationId: a.id, accountRef: `IFB-${a.tag}`, name: "Kemi" } });
    await signInAs(a.users.ENGINEER);

    const fat = await createAsset(request("/api/assets", { method: "POST", body: { code: `FAT-${a.tag}`, name: "Akute FAT 3", type: "FAT", status: "INSTALLED", geometry: point(3.61, 6.61) } }));
    expect(fat!.status).toBe(201);
    // Not cables, PoPs or commissioned boxes.
    expect((await createAsset(request("/api/assets", { method: "POST", body: { code: `P2-${a.tag}`, name: "PoP", type: "POP", geometry: point(3.62, 6.62) } })))!.status).toBe(403);
    expect((await createAsset(request("/api/assets", { method: "POST", body: { code: `C2-${a.tag}`, name: "Cable", type: "CABLE", strandCount: 12, geometry: { type: "LineString", coordinates: [[3.6, 6.6], [3.61, 6.61]] } } })))!.status).toBe(403);
    expect((await createAsset(request("/api/assets", { method: "POST", body: { code: `F3-${a.tag}`, name: "FAT", type: "FAT", status: "COMMISSIONED", geometry: point(3.63, 6.63) } })))!.status).toBe(403);

    // Moves a commissioned box to its real position, but cannot rename it or move a PoP.
    const moved = await updateAsset(request(`/api/assets/${installed.id}`, { method: "PATCH", body: { geometry: point(3.6005, 6.6005), version: installed.version } }), params({ id: installed.id }));
    expect(moved!.status).toBe(200);
    expect((await updateAsset(request(`/api/assets/${installed.id}`, { method: "PATCH", body: { name: "Renamed", version: installed.version + 1 } }), params({ id: installed.id })))!.status).toBe(403);
    expect((await updateAsset(request(`/api/assets/${pop.id}`, { method: "PATCH", body: { geometry: point(3.51, 6.51), version: pop.version } }), params({ id: pop.id })))!.status).toBe(403);

    // Adds a customer and places an existing one; cannot change their details.
    const added = await readJson<{ id: string }>(await createCustomer(request("/api/customers", { method: "POST", body: { accountRef: `NEW-${a.tag}`, name: "Ade", latitude: 6.6, longitude: 3.6 } })));
    expect(added.status).toBe(201);
    const placed = await updateCustomer(request(`/api/customers/${unplaced.id}`, { method: "PATCH", body: { latitude: 6.602, longitude: 3.602 } }), params({ id: unplaced.id }));
    expect(placed!.status).toBe(200);
    expect((await prisma.customer.findUnique({ where: { id: unplaced.id } }))?.latitude).toBe(6.602);
    expect((await updateCustomer(request(`/api/customers/${unplaced.id}`, { method: "PATCH", body: { name: "Changed" } }), params({ id: unplaced.id })))!.status).toBe(403);
    expect((await updateCustomer(request(`/api/customers/${unplaced.id}`, { method: "PATCH", body: { latitude: null, longitude: null } }), params({ id: unplaced.id })))!.status).toBe(403);
  });
});
