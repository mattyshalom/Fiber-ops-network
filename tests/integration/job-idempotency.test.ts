import { beforeAll, describe, expect, it } from "vitest";
import { runDegradationJob, runSlaForecastJob } from "@/lib/p5/jobs";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/webhooks/crypto";
import { createClosure, createOrg } from "./helpers";

/**
 * The nightly jobs must be safe to re-run: the same inputs give the same
 * stored values, a re-run writes nothing, and each run leaves exactly one
 * summary audit row (never one per closure or customer).
 */
let org: Awaited<ReturnType<typeof createOrg>>;
const closures: string[] = [];

beforeAll(async () => {
  org = await createOrg("Jobs");
  // 3 years → 15%; 15 years → 75% (WARNING); 19 years → 95% (CRITICAL). No splices.
  for (const [code, installed] of [["J-1", "2023-11-01"], ["J-2", "2011-11-01"], ["J-3", "2007-11-01"]] as const) {
    closures.push((await createClosure(org.id, `${code}-${org.tag}`, installed)).id);
  }
  await prisma.customer.createMany({ data: [1, 2, 3].map((n) => ({ organizationId: org.id, accountRef: `JC-${n}-${org.tag}`, name: `Job customer ${n}` })) });
  await prisma.webhookSubscription.create({
    data: { organizationId: org.id, url: "https://example.com/jobs", events: ["degradation.thresholdCrossed", "sla.riskElevated"], secretEncrypted: encryptSecret("whsec_j"), secretHint: "j" },
  });
});

const stored = () => prisma.asset.findMany({ where: { id: { in: closures } }, orderBy: { code: "asc" }, select: { version: true, properties: true } });
const bands = (rows: Awaited<ReturnType<typeof stored>>) => rows.map((r) => (r.properties as { closure: { degradationBand: string } }).closure.degradationBand);

describe("degradation job", () => {
  it("scores every closure on the first run and nothing changes on the second", async () => {
    const first = await runDegradationJob(org.id);
    expect([first.closures, first.updated, first.unchanged]).toEqual([3, 3, 0]);
    const afterFirst = await stored();
    expect(bands(afterFirst)).toEqual(["OK", "WARNING", "CRITICAL"]);

    const second = await runDegradationJob(org.id);
    expect([second.updated, second.unchanged]).toEqual([0, 3]);
    const afterSecond = await stored();
    expect(afterSecond.map((r) => r.version)).toEqual(afterFirst.map((r) => r.version)); // no writes
    expect(afterSecond.map((r) => r.properties)).toEqual(afterFirst.map((r) => r.properties));
  });

  it("writes one summary audit row per run, not one per closure", async () => {
    expect(await prisma.auditEvent.count({ where: { organizationId: org.id, action: "P5_DEGRADATION_JOB_COMPLETED" } })).toBe(2);
    expect(await prisma.auditEvent.count({ where: { organizationId: org.id, entityId: { in: closures } } })).toBe(0);
  });

  it("queues a crossing webhook only on the run that crossed (WARNING and CRITICAL once each)", async () => {
    const deliveries = await prisma.webhookDelivery.findMany({ where: { organizationId: org.id, event: "degradation.thresholdCrossed" } });
    expect(deliveries.map((d) => (d.payload as { data: { band: string } }).data.band).sort()).toEqual(["CRITICAL", "WARNING"]);
  });
});

describe("SLA forecast job", () => {
  it("is idempotent and never treats UNKNOWN as an elevation", async () => {
    const first = await runSlaForecastJob(org.id, 90);
    expect(first.customers).toBe(3);
    expect(first.risks.UNKNOWN).toBe(3); // no traced paths in this fixture
    const second = await runSlaForecastJob(org.id, 90);
    expect([second.updated, second.unchanged]).toEqual([0, 3]);
    expect(await prisma.webhookDelivery.count({ where: { organizationId: org.id, event: "sla.riskElevated" } })).toBe(0);
    expect(await prisma.auditEvent.count({ where: { organizationId: org.id, action: "P5_SLA_FORECAST_JOB_COMPLETED" } })).toBe(2);
  });
});
