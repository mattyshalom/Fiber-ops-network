import { beforeAll, describe, expect, it } from "vitest";
import { POST as initiate } from "@/app/api/projects/[id]/closeout/route";
import { PATCH as setGate } from "@/app/api/projects/[id]/closeout/gates/[gate]/route";
import { POST as signOff } from "@/app/api/projects/[id]/closeout/signoffs/route";
import { POST as waive } from "@/app/api/projects/[id]/closeout/waivers/route";
import { POST as close } from "@/app/api/projects/[id]/close/route";
import { POST as reopen } from "@/app/api/projects/[id]/reopen/route";
import { CLOSEOUT_GATES, REQUIRED_SIGNOFF_ROLES } from "@/lib/closeout";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/webhooks/crypto";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * A project closeout walked through every gate and sign-off, closed, then
 * challenged: a CLOSED closeout must reject edits, its snapshot and hash must
 * not change, and reopening + closing again must keep the earlier snapshot.
 */
type Closeout = { id: string; version: number; status: string; snapshot: unknown; snapshotHash: string | null };
let org: Awaited<ReturnType<typeof createOrg>>;
let projectId: string;
let version: number;
let firstClose: Closeout;

const p = () => params({ id: projectId });
async function step(response: Response | undefined) {
  const r = await readJson<Closeout & { error?: string }>(response);
  if (r.status === 200 || r.status === 201) version = r.body.version;
  return r;
}

beforeAll(async () => {
  org = await createOrg("Closeout");
  projectId = (await prisma.project.create({ data: { organizationId: org.id, code: `CO-${org.tag}`, name: "Closeout project" } })).id;
  await prisma.webhookSubscription.create({
    data: { organizationId: org.id, url: "https://example.com/closeout", events: ["project.closeoutReady"], secretEncrypted: encryptSecret("whsec_c"), secretHint: "c" },
  });

  await signInAs(org.users.NETWORK_PLANNER);
  expect((await step(await initiate(request(`/api/projects/${projectId}/closeout`, { method: "POST" }), p()))).status).toBeLessThan(300);
  for (const gate of CLOSEOUT_GATES) {
    const r = await step(await setGate(request("/x", { method: "PATCH", body: { status: "PASSED", version } }), params({ id: projectId, gate })));
    expect(r.status, `gate ${gate}: ${r.body.error}`).toBe(200);
  }
  await signInAs(org.users.ORG_ADMIN);
  for (const role of REQUIRED_SIGNOFF_ROLES) {
    const r = await step(await signOff(request("/x", { body: { role, version } }), p()));
    expect(r.status, `sign-off ${role}: ${r.body.error}`).toBe(200);
  }
});

describe("closeout readiness webhook", () => {
  it("queues project.closeoutReady exactly once, when the last sign-off makes it ready", async () => {
    const deliveries = await prisma.webhookDelivery.findMany({ where: { organizationId: org.id, event: "project.closeoutReady" } });
    expect(deliveries).toHaveLength(1);
    expect((deliveries[0].payload as { data: { projectId: string } }).data.projectId).toBe(projectId);
  });
});

describe("closing", () => {
  it("closes with a snapshot and hash, and marks the project completed", async () => {
    const r = await step(await close(request("/x", { body: { version } }), p()));
    expect(r.status, r.body.error).toBe(200);
    firstClose = r.body;
    expect(firstClose.status).toBe("CLOSED");
    expect(firstClose.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).status).toBe("COMPLETED");
  });

  it("rejects gate, waiver and sign-off changes on a CLOSED closeout", async () => {
    await signInAs(org.users.ORG_ADMIN);
    const gate = await readJson<{ error: string }>(await setGate(request("/x", { method: "PATCH", body: { status: "PENDING", version } }), params({ id: projectId, gate: "handover" })));
    expect(gate.status).toBe(409);
    const waiver = await readJson(await waive(request("/x", { body: { gate: "punchList", reason: "late change", version } }), p()));
    expect(waiver.status).toBe(409);
    const sign = await readJson(await signOff(request("/x", { body: { role: "ORG_ADMIN", version } }), p()));
    expect(sign.status).toBe(409);
  });

  it("leaves the snapshot, hash and gates exactly as closed", async () => {
    const stored = await prisma.projectCloseout.findUniqueOrThrow({ where: { id: firstClose.id } });
    expect(stored.snapshotHash).toBe(firstClose.snapshotHash);
    expect(stored.snapshot).toEqual(firstClose.snapshot);
    expect((stored.gates as Record<string, { status: string }>).handover.status).toBe("PASSED");
  });

  it("closing again is a no-op that returns the same snapshot", async () => {
    const r = await readJson<Closeout>(await close(request("/x", { body: { version } }), p()));
    expect(r.status).toBe(200);
    expect(r.body.snapshotHash).toBe(firstClose.snapshotHash);
  });
});

describe("reopening", () => {
  it("only administrators can reopen", async () => {
    await signInAs(org.users.NETWORK_PLANNER);
    expect((await reopen(request("/x", { body: { version, reason: "x" } }), p()))!.status).toBe(403);
  });

  it("reopen keeps the snapshot; a second close keeps the first snapshot in the audit trail", async () => {
    await signInAs(org.users.ORG_ADMIN);
    const reopened = await step(await reopen(request("/x", { body: { version, reason: "As-built correction" } }), p()));
    expect(reopened.status).toBe(200);
    expect(reopened.body.status).toBe("REOPENED");
    expect(reopened.body.snapshotHash).toBe(firstClose.snapshotHash);

    const reclosed = await step(await close(request("/x", { body: { version } }), p()));
    expect(reclosed.status, reclosed.body.error).toBe(200);
    expect(reclosed.body.snapshotHash).toMatch(/^[0-9a-f]{64}$/);

    // The superseded snapshot must still be recoverable after the second close.
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { organizationId: org.id, action: "PROJECT_REOPENED" } });
    const details = audit.details as { supersededSnapshotHash?: string; supersededSnapshot?: unknown };
    expect(details.supersededSnapshotHash).toBe(firstClose.snapshotHash);
    expect(details.supersededSnapshot).toEqual(firstClose.snapshot);
  });
});
