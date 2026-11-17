import { beforeAll, describe, expect, it } from "vitest";
import { GET as listCustomers } from "@/app/api/customers/route";
import { GET as listAssets } from "@/app/api/assets/route";
import { DELETE as deleteAsset, PATCH as patchAsset } from "@/app/api/assets/[id]/route";
import { GET as health } from "@/app/api/p5/health/route";
import { GET as sla } from "@/app/api/p5/sla/route";
import { GET as roi } from "@/app/api/p5/reports/roi/[projectId]/route";
import { GET as listWebhooks } from "@/app/api/p5/webhooks/route";
import { DELETE as deleteWebhook } from "@/app/api/p5/webhooks/[id]/route";
import { GET as webhookDeliveries } from "@/app/api/p5/webhooks/[id]/deliveries/route";
import { GET as otdrTrace } from "@/app/api/p5/otdr/traces/[id]/route";
import { PATCH as reviewFault } from "@/app/api/p5/otdr/faults/[id]/route";
import { runDegradationJob } from "@/lib/p5/jobs";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/webhooks/crypto";
import { createClosure, createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * Two organizations hold the same kinds of data. Every list returns only the
 * caller's rows, and every by-id route answers 404 (not 403) for the other
 * organization's ids, so existence is not leaked either.
 */
let a: Awaited<ReturnType<typeof createOrg>>;
let b: Awaited<ReturnType<typeof createOrg>>;
const ids = {} as Record<string, string>;

beforeAll(async () => {
  a = await createOrg("Org A");
  b = await createOrg("Org B");
  for (const org of [a, b]) {
    const key = org === a ? "a" : "b";
    await prisma.customer.create({ data: { organizationId: org.id, accountRef: `CUST-${org.tag}`, name: `Customer ${key}`, slaRiskScore: "HIGH" } });
    ids[`closure_${key}`] = (await createClosure(org.id, `CL-${org.tag}`, "2008-01-01")).id;
    ids[`project_${key}`] = (await prisma.project.create({ data: { organizationId: org.id, code: `P-${org.tag}`, name: `Project ${key}` } })).id;
    ids[`webhook_${key}`] = (await prisma.webhookSubscription.create({ data: { organizationId: org.id, url: "https://example.com/hook", events: ["otdr.faultDetected"], secretEncrypted: encryptSecret("whsec_x"), secretHint: "x" } })).id;
    const trace = await prisma.otdrTrace.create({ data: { organizationId: org.id, fileName: `t-${key}.csv`, format: "TEXT", rawContent: Buffer.from("x"), events: [], analysis: {} } });
    ids[`trace_${key}`] = trace.id;
    ids[`fault_${key}`] = (await prisma.otdrFault.create({ data: { organizationId: org.id, traceId: trace.id, eventIndex: 0, reason: "HIGH_LOSS", distanceKm: 1, lossDb: 2, eventType: "splice" } })).id;
    await runDegradationJob(org.id);
  }
});

describe("organization isolation", () => {
  it("lists only the caller's customers and assets", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const customers = await readJson<Array<{ accountRef: string }>>(await listCustomers());
    expect(customers.body.map((c) => c.accountRef)).toEqual([`CUST-${a.tag}`]);
    const assets = await readJson<Array<{ code: string }>>(await listAssets(request("/api/assets")));
    expect(assets.body.map((x) => x.code)).toEqual([`CL-${a.tag}`]);
  });

  it("scopes P5 results to the caller's organization", async () => {
    await signInAs(a.users.NETWORK_PLANNER);
    const h = await readJson<{ closures: Array<{ code: string }> }>(await health(request("/api/p5/health")));
    expect(h.body.closures.map((c) => c.code)).toEqual([`CL-${a.tag}`]);
    const s = await readJson<{ atRisk: Array<{ accountRef: string }> }>(await sla());
    expect(s.body.atRisk.map((c) => c.accountRef)).toEqual([`CUST-${a.tag}`]);
  });

  it("answers 404 for another organization's ids on every by-id route", async () => {
    await signInAs(a.users.ORG_ADMIN);
    expect((await patchAsset(request(`/api/assets/${ids.closure_b}`, { method: "PATCH", body: { name: "hijacked", version: 2 } }), params({ id: ids.closure_b })))!.status).toBe(404);
    expect((await deleteAsset(request(`/api/assets/${ids.closure_b}`, { method: "DELETE", body: { version: 2 } }), params({ id: ids.closure_b })))!.status).toBe(404);
    expect((await roi(request(`/api/p5/reports/roi/${ids.project_b}`), params({ projectId: ids.project_b })))!.status).toBe(404);
    expect((await otdrTrace(request(`/api/p5/otdr/traces/${ids.trace_b}`), params({ id: ids.trace_b })))!.status).toBe(404);
    expect((await reviewFault(request(`/api/p5/otdr/faults/${ids.fault_b}`, { method: "PATCH", body: { status: "RESOLVED" } }), params({ id: ids.fault_b })))!.status).toBe(404);
    expect((await webhookDeliveries(request(`/api/p5/webhooks/${ids.webhook_b}/deliveries`), params({ id: ids.webhook_b })))!.status).toBe(404);
    expect((await deleteWebhook(request(`/api/p5/webhooks/${ids.webhook_b}`, { method: "DELETE" }), params({ id: ids.webhook_b })))!.status).toBe(404);
  });

  it("leaves the other organization's rows untouched after those attempts", async () => {
    expect(await prisma.webhookSubscription.count({ where: { id: ids.webhook_b } })).toBe(1);
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: ids.closure_b } })).name).toBe(`CL-${b.tag}`);
    expect((await prisma.otdrFault.findUniqueOrThrow({ where: { id: ids.fault_b } })).status).toBe("PENDING");
    await signInAs(a.users.ORG_ADMIN);
    const hooks = await readJson<Array<{ id: string }>>(await listWebhooks());
    expect(hooks.body.map((h) => h.id)).toEqual([ids.webhook_a]);
  });

  it("scopes the nightly jobs: each run only touches its own organization", async () => {
    const before = await prisma.asset.findUniqueOrThrow({ where: { id: ids.closure_b }, select: { version: true } });
    await runDegradationJob(a.id);
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: ids.closure_b }, select: { version: true } });
    expect(after.version).toBe(before.version);
  });
});
