import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { resetRateLimits } from "@/lib/rate-limit";
import { encryptSecret } from "@/lib/webhooks/crypto";
import { createOrg, params, readJson, request, signInAs } from "./helpers";

/**
 * Feature switches are read once at start-up (lib/feature-flags.ts), so each
 * "switched off" case reloads the modules with that variable set to false —
 * the same as restarting the app with a different .env.
 */
let org: Awaited<ReturnType<typeof createOrg>>;
let webhookId: string;

beforeAll(async () => {
  org = await createOrg("Flags");
  webhookId = (await prisma.webhookSubscription.create({
    data: { organizationId: org.id, url: "https://example.com/flags", events: ["otdr.faultDetected"], secretEncrypted: encryptSecret("whsec_f"), secretHint: "f" },
  })).id;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function withFlagOff<T>(variable: string, run: () => Promise<T>) {
  vi.stubEnv(variable, "false");
  vi.resetModules();
  return run();
}

describe("feature switches", () => {
  it.each([
    ["P5_DEGRADATION_JOB_ENABLED", "@/app/api/p5/health/route", () => [request("/api/p5/health")]],
    ["P5_SLA_FORECAST_ENABLED", "@/app/api/p5/sla/route", () => []],
    ["P5_OTDR_PARSER_ENABLED", "@/app/api/p5/otdr/traces/route", () => []],
    ["P5_WEBHOOKS_ENABLED", "@/app/api/p5/webhooks/route", () => []],
  ])("%s=false makes its API answer 404", async (variable, modulePath, args) => {
    await withFlagOff(variable, async () => {
      const route = await import(/* @vite-ignore */ modulePath);
      await signInAs(org.users.ORG_ADMIN);
      const response = await route.GET(...(args as () => unknown[])());
      expect(response.status).toBe(404);
    });
  });

  it("P5_ROI_REPORTS_ENABLED=false makes the ROI report answer 404", async () => {
    await withFlagOff("P5_ROI_REPORTS_ENABLED", async () => {
      const route = await import("@/app/api/p5/reports/roi/[projectId]/route");
      await signInAs(org.users.ORG_ADMIN);
      const project = await prisma.project.create({ data: { organizationId: org.id, code: `F-${org.tag}`, name: "Flags" } });
      expect((await route.GET(request("/x"), params({ projectId: project.id })))!.status).toBe(404);
    });
  });

  it("P5_WEBHOOKS_ENABLED=false stops events being queued", async () => {
    await withFlagOff("P5_WEBHOOKS_ENABLED", async () => {
      const { enqueueWebhookEvent } = await import("@/lib/webhooks/emit");
      expect(await enqueueWebhookEvent(prisma, org.id, "otdr.faultDetected", { x: 1 })).toBe(0);
    });
    // Switch back on (as after restarting with the variable restored): the event is queued again.
    vi.unstubAllEnvs();
    vi.resetModules();
    const { enqueueWebhookEvent } = await import("@/lib/webhooks/emit");
    expect(await enqueueWebhookEvent(prisma, org.id, "otdr.faultDetected", { x: 1 })).toBe(1);
  });
});

describe("rate limits", () => {
  it("allows 10 webhook test sends per organization per minute, then 429 with Retry-After", async () => {
    resetRateLimits();
    const { POST: sendTest } = await import("@/app/api/p5/webhooks/[id]/test/route");
    await signInAs(org.users.ORG_ADMIN);
    // Disabled subscription: each call is rejected after the limiter (409), so nothing is actually sent.
    await prisma.webhookSubscription.update({ where: { id: webhookId }, data: { active: false } });
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) statuses.push((await sendTest(request("/x", { method: "POST" }), params({ id: webhookId })))!.status);
    expect(statuses.slice(0, 10).every((s) => s === 409)).toBe(true);
    expect(statuses[10]).toBe(429);
    const limited = await sendTest(request("/x", { method: "POST" }), params({ id: webhookId }));
    expect(Number(limited!.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await readJson<{ code: string }>(limited)).body.code).toBe("RATE_LIMITED");
  });

  it("limits OTDR analyses per user, not per organization", async () => {
    resetRateLimits();
    const { POST: upload } = await import("@/app/api/p5/otdr/traces/route");
    const empty = () => request("/x", { body: new FormData() }); // rejected with 400 after the limiter
    await signInAs(org.users.ENGINEER);
    const statuses: number[] = [];
    for (let i = 0; i < 21; i += 1) statuses.push((await upload(empty()))!.status);
    expect(statuses.slice(0, 20).every((s) => s === 400)).toBe(true);
    expect(statuses[20]).toBe(429);
    await signInAs(org.users.NOC_ENGINEER);
    expect((await upload(empty()))!.status).toBe(400); // another user still has their own allowance
  });
});
