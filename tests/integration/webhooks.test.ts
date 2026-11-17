import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as createWebhook } from "@/app/api/p5/webhooks/route";
import { PATCH as updateWebhook } from "@/app/api/p5/webhooks/[id]/route";
import { POST as rotateSecret } from "@/app/api/p5/webhooks/[id]/rotate/route";
import { saveOtdrTrace, type OtdrAnalysis } from "@/lib/otdr/analyze-trace";
import { prisma } from "@/lib/prisma";
import { verifySignature } from "@/lib/webhooks/crypto";
import { deliverDueWebhooks, deliverOne } from "@/lib/webhooks/deliver";
import { enqueueTestEvent, enqueueWebhookEvent } from "@/lib/webhooks/emit";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * Webhooks end to end against a real HTTP receiver that verifies signatures
 * the way an integrator would (401 on a bad signature).
 */
type Received = { headers: http.IncomingHttpHeaders; body: string };
let org: Awaited<ReturnType<typeof createOrg>>;
let server: http.Server;
let baseUrl: string;
let secret: string;
let subscriptionId: string;
let mode: "verify" | "fail" | "redirect" = "verify";
const received: Received[] = [];

beforeAll(async () => {
  org = await createOrg("Webhooks");
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      if (mode === "fail") return res.writeHead(500).end("down");
      if (mode === "redirect") return res.writeHead(302, { Location: "http://169.254.169.254/" }).end();
      const ok = verifySignature(secret, body, req.headers["x-fiberops-signature"] as string);
      res.writeHead(ok ? 200 : 401).end(ok ? "ok" : "bad signature");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = "false";
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const allowLocal = (on: boolean) => { process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS = on ? "true" : "false"; };
const latest = () => prisma.webhookDelivery.findFirstOrThrow({ where: { organizationId: org.id }, orderBy: { createdAt: "desc" } });

describe("registration", () => {
  it("refuses private targets while the guard is on (production setting)", async () => {
    allowLocal(false);
    await signInAs(org.users.ORG_ADMIN);
    const r = await readJson<{ error: string }>(await createWebhook(request("/x", { body: { url: `${baseUrl}/hook`, events: ["otdr.faultDetected"] } })));
    expect(r.status).toBe(400);
  });

  it("only administrators can register webhooks", async () => {
    allowLocal(true);
    await signInAs(org.users.NETWORK_PLANNER);
    expect((await createWebhook(request("/x", { body: { url: `${baseUrl}/hook`, events: ["otdr.faultDetected"] } })))!.status).toBe(403);
  });

  it("creates a subscription and returns its secret once", async () => {
    await signInAs(org.users.ORG_ADMIN);
    const r = await readJson<{ id: string; secret: string; secretHint: string }>(await createWebhook(request("/x", { body: { url: `${baseUrl}/hook`, events: ["otdr.faultDetected"] } })));
    expect(r.status).toBe(201);
    expect(r.body.secret).toMatch(/^whsec_/);
    secret = r.body.secret;
    subscriptionId = r.body.id;
    const row = await prisma.webhookSubscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    expect(row.secretEncrypted).not.toContain(secret);
  });
});

describe("events and delivery", () => {
  it("queues nothing when the causing transaction rolls back", async () => {
    const before = await prisma.webhookDelivery.count({ where: { organizationId: org.id } });
    await expect(prisma.$transaction(async (tx) => {
      await enqueueWebhookEvent(tx, org.id, "otdr.faultDetected", { traceId: "rolled-back" });
      throw new Error("abort");
    })).rejects.toThrow("abort");
    expect(await prisma.webhookDelivery.count({ where: { organizationId: org.id } })).toBe(before);
  });

  it("delivers otdr.faultDetected from a saved trace with a valid signature", async () => {
    mode = "verify";
    const analysis = {
      launch: { endpointId: "x", label: "C1 F01 end A", box: null },
      path: { documentedLengthM: 0, stop: { reason: "END_OF_RECORDS", detail: "" }, segments: [] },
      events: [], attention: [], warnings: [],
      faults: [{ eventIndex: 0, reason: "HIGH_LOSS", detail: "1.8 dB", described: "C1 F01, 200 m", location: { status: "NO_PATH", detail: "" }, affected: [{ id: "c1", accountRef: "A-1", name: "One" }], atRisk: [] }],
    } as unknown as OtdrAnalysis;
    const trace = { format: "TEXT" as const, events: [{ index: 0, type: "splice" as const, rawType: "splice", distanceM: 1200, lossDb: 1.8, reflectanceDb: null }], wavelengthNm: 1310, fiberEndM: null, warnings: [] };
    const saved = await saveOtdrTrace({ organizationId: org.id, actorId: org.users.ENGINEER.id, fileName: "it.csv", rawContent: Buffer.from("x"), trace, launchEndpointId: "00000000-0000-4000-8000-000000000000", analysis });

    const result = await deliverDueWebhooks();
    expect(result.delivered).toBeGreaterThanOrEqual(1);
    const hit = received.find((r) => r.headers["x-fiberops-event"] === "otdr.faultDetected")!;
    expect(hit).toBeTruthy();
    expect(verifySignature(secret, hit.body, hit.headers["x-fiberops-signature"] as string)).toBe(true);
    const payload = JSON.parse(hit.body);
    expect(payload.data).toMatchObject({ traceId: saved.id, faultCount: 1, affectedCustomers: 1 });
    expect((await latest()).status).toBe("DELIVERED");
  });

  it("retries on the schedule 5 s, 15 s, 45 s, 2 min, then fails with an audit entry", async () => {
    mode = "fail";
    const { id } = await enqueueTestEvent(prisma, org.id, subscriptionId, "it");
    const delays: number[] = [];
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(await deliverOne(id)).toBe(attempt < 5 ? "retrying" : "failed");
      const d = await prisma.webhookDelivery.findUniqueOrThrow({ where: { id } });
      if (attempt < 5) {
        delays.push(Math.round((d.nextAttemptAt.getTime() - d.lastAttemptAt!.getTime()) / 1000));
        await prisma.webhookDelivery.update({ where: { id }, data: { nextAttemptAt: new Date(0) } }); // skip the wait
      } else {
        expect([d.status, d.attempts, d.responseStatus]).toEqual(["FAILED", 5, 500]);
      }
    }
    expect(delays).toEqual([5, 15, 45, 120]);
    expect(await prisma.auditEvent.count({ where: { organizationId: org.id, action: "WEBHOOK_DELIVERY_FAILED", entityId: subscriptionId } })).toBe(1);
  });

  it("after rotation the receiver rejects deliveries signed for the old secret (401) and accepts the new one", async () => {
    mode = "verify";
    const oldSecret = secret;
    await signInAs(org.users.ORG_ADMIN);
    const rotated = await readJson<{ secret: string }>(await rotateSecret(request("/x", { method: "POST" }), params({ id: subscriptionId })));
    expect(rotated.body.secret).not.toBe(oldSecret);
    // Receiver still configured with the old secret → our new signature is rejected.
    const first = await enqueueTestEvent(prisma, org.id, subscriptionId, "it");
    expect(await deliverOne(first.id)).toBe("retrying");
    expect((await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: first.id } })).responseStatus).toBe(401);
    // Receiver updated with the new secret → accepted.
    secret = rotated.body.secret;
    await prisma.webhookDelivery.update({ where: { id: first.id }, data: { nextAttemptAt: new Date(0) } });
    expect(await deliverOne(first.id)).toBe("delivered");
  });

  it("does not follow redirects (a redirect to the metadata address is just a failed attempt)", async () => {
    mode = "redirect";
    const before = received.length;
    const { id } = await enqueueTestEvent(prisma, org.id, subscriptionId, "it");
    expect(await deliverOne(id)).toBe("retrying");
    const d = await prisma.webhookDelivery.findUniqueOrThrow({ where: { id } });
    expect([d.responseStatus, d.lastError]).toEqual([302, "HTTP 302: redirects are not followed"]);
    expect(received.length).toBe(before + 1); // the original request only
  });

  it("refuses to send for a disabled subscription", async () => {
    mode = "verify";
    await signInAs(org.users.ORG_ADMIN);
    await updateWebhook(request("/x", { method: "PATCH", body: { active: false } }), params({ id: subscriptionId }));
    const before = received.length;
    const { id } = await enqueueTestEvent(prisma, org.id, subscriptionId, "it");
    expect(await deliverOne(id)).toBe("failed");
    expect(received.length).toBe(before);
    expect((await prisma.webhookDelivery.findUniqueOrThrow({ where: { id } })).lastError).toBe("The subscription is disabled.");
  });
});
