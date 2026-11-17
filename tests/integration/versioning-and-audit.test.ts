import { beforeAll, describe, expect, it } from "vitest";
import { PATCH as patchAsset } from "@/app/api/assets/[id]/route";
import { POST as createCustomer } from "@/app/api/customers/route";
import { prisma } from "@/lib/prisma";
import { createClosure, createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * Optimistic concurrency (409 + currentVersion) and the audit contract: one
 * audit row per successful mutation, none when the mutation fails.
 */
let org: Awaited<ReturnType<typeof createOrg>>;
let assetId: string;

const auditCount = (where: Record<string, unknown>) => prisma.auditEvent.count({ where: { organizationId: org.id, ...where } });

beforeAll(async () => {
  org = await createOrg("Versioning");
  assetId = (await createClosure(org.id, `VC-${org.tag}`)).id;
});

describe("version conflicts", () => {
  it("returns 409 with currentVersion for a stale edit, and the retry with that version succeeds", async () => {
    await signInAs(org.users.ORG_ADMIN);
    const first = await readJson<{ version: number }>(await patchAsset(request("/x", { method: "PATCH", body: { name: "First edit", version: 1 } }), params({ id: assetId })));
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(2);

    // A second editor still holding version 1.
    const stale = await readJson<{ code?: string; currentVersion?: number }>(await patchAsset(request("/x", { method: "PATCH", body: { name: "Stale edit", version: 1 } }), params({ id: assetId })));
    expect(stale.status).toBe(409);
    expect(stale.body.currentVersion).toBe(2);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: assetId } })).name).toBe("First edit");

    const retry = await readJson<{ version: number; name: string }>(await patchAsset(request("/x", { method: "PATCH", body: { name: "Retried edit", version: stale.body.currentVersion } }), params({ id: assetId })));
    expect(retry.status).toBe(200);
    expect(retry.body.version).toBe(3);
  });

  it("only one of two concurrent edits with the same version wins", async () => {
    await signInAs(org.users.ORG_ADMIN);
    const { version } = await prisma.asset.findUniqueOrThrow({ where: { id: assetId }, select: { version: true } });
    const results = await Promise.all(["Racer A", "Racer B"].map((name) => patchAsset(request("/x", { method: "PATCH", body: { name, version } }), params({ id: assetId }))));
    expect(results.map((r) => r!.status).sort()).toEqual([200, 409]);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: assetId } })).version).toBe(version + 1);
  });
});

describe("audit trail", () => {
  it("writes exactly one audit row per successful asset edit and none for a rejected one", async () => {
    await signInAs(org.users.ORG_ADMIN);
    const before = await auditCount({ entityId: assetId });
    const { version } = await prisma.asset.findUniqueOrThrow({ where: { id: assetId }, select: { version: true } });
    expect((await patchAsset(request("/x", { method: "PATCH", body: { name: "Audited edit", version } }), params({ id: assetId })))!.status).toBe(200);
    expect(await auditCount({ entityId: assetId })).toBe(before + 1);
    expect((await patchAsset(request("/x", { method: "PATCH", body: { name: "Rejected", version } }), params({ id: assetId })))!.status).toBe(409);
    expect(await auditCount({ entityId: assetId })).toBe(before + 1);
  });

  it("rolls back the audit row with the mutation (duplicate customer)", async () => {
    await signInAs(org.users.NETWORK_PLANNER);
    const body = { accountRef: `AUD-${org.tag}`, name: "Audited Customer" };
    expect((await createCustomer(request("/api/customers", { body })))!.status).toBe(201);
    const after = await auditCount({ action: "CUSTOMER_CREATED" });
    expect(after).toBe(1);
    expect((await createCustomer(request("/api/customers", { body })))!.status).toBe(409);
    expect(await auditCount({ action: "CUSTOMER_CREATED" })).toBe(1);
    expect(await prisma.customer.count({ where: { organizationId: org.id, accountRef: body.accountRef } })).toBe(1);
  });

  it("refuses edits from roles without permission and records nothing", async () => {
    await signInAs(org.users.CUSTOMER_SUPPORT);
    const before = await auditCount({});
    const { version } = await prisma.asset.findUniqueOrThrow({ where: { id: assetId }, select: { version: true } });
    expect((await patchAsset(request("/x", { method: "PATCH", body: { name: "Support edit", version } }), params({ id: assetId })))!.status).toBe(403);
    expect(await auditCount({})).toBe(before);
  });
});
